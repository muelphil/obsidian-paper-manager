/**
 * Feature 4: summarizes papers with an LLM. For each paper: read the linked PDF's text, send it
 * with the instructions to the configured model, and write the answer into the note.
 *
 * Notes whose body is still empty are filled directly. Notes that already have content are never
 * overwritten silently: their summaries are collected and shown in a review dialog afterwards.
 */
import { Component, MarkdownRenderer, Modal, Notice, Setting, TFile, getFrontMatterInfo, normalizePath } from "obsidian";
import { setStatus } from "../../core/actions";
import { destructiveButton } from "../../core/ui";
import { JobModal } from "../../core/job-modal";
import { Job } from "../../core/jobs";
import { chat, resolveModel } from "../../core/llm";
import { noModelNotice } from "../../core/ai-gate";
import { readPaper, resolvePdf, toText } from "../../core/paper";
import type PaperManagerPlugin from "../../main";
import { extractPdfText } from "./pdf-text";
import { arxivFullText, arxivIdOf, arxivRecord, monthsBetween } from "./arxiv-text";
import { DEFAULT_INSTRUCTIONS, buildMessages, cleanAnswer, instructionsFromFile } from "./prompt";

interface Review {
	item: number;
	file: TFile;
	markdown: string;
}

/** YYYY-MM-DD in local time (toISOString would shift local midnight to the previous day). */
function localDate(d: Date): string {
	return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

/** The publication date of a paper note (date property), if it has at least a year. */
function parsePublished(fm: Record<string, unknown> | undefined): Date | null {
	const raw = fm?.["publication date"] ?? fm?.datePublished ?? fm?.date ?? fm?.year;
	const text = raw instanceof Date ? raw.toISOString() : toText(raw ?? "");
	const m = /(\d{4})(?:-(\d{2}))?(?:-(\d{2}))?/.exec(text);
	if (!m) return null;
	// Only a year: assume mid-year, so a preprint from early the same year is not flagged.
	return new Date(Number(m[1]), m[2] ? Number(m[2]) - 1 : 6, m[3] ? Number(m[3]) : 1);
}

async function instructions(plugin: PaperManagerPlugin): Promise<string> {
	const path = plugin.settings.summarizer.promptPath.trim();
	if (!path) return DEFAULT_INSTRUCTIONS;
	const file = plugin.app.vault.getAbstractFileByPath(normalizePath(path));
	if (!(file instanceof TFile)) throw new Error(`Prompt file not found: ${path}`);
	return instructionsFromFile(await plugin.app.vault.cachedRead(file));
}

async function hasBody(plugin: PaperManagerPlugin, file: TFile): Promise<boolean> {
	const content = await plugin.app.vault.cachedRead(file);
	return content.slice(getFrontMatterInfo(content).contentStart).trim() !== "";
}

async function writeSummary(
	plugin: PaperManagerPlugin,
	file: TFile,
	markdown: string,
	mode: "replace" | "append",
): Promise<void> {
	await plugin.app.vault.process(file, (data) => {
		if (mode === "append") return `${data.trimEnd()}\n\n${markdown}\n`;
		return `${data.slice(0, getFrontMatterInfo(data).contentStart)}${markdown}\n`;
	});
	const status = plugin.settings.summarizer.statusAfter.trim();
	if (status) await setStatus(plugin.app, plugin.settings, file, status);
}

/** Shows summaries for notes that already had content, one after the other. */
class ReviewModal extends Modal {
	private index = 0;
	private renderer = new Component();
	private resume: HTMLElement;
	private saving = false;

	constructor(
		private plugin: PaperManagerPlugin,
		private reviews: Review[],
		private job: Job,
	) {
		super(plugin.app);
		this.modalEl.addClass("pm-import-modal");
		this.resume = plugin.addStatusBarItem();
		this.resume.addClass("mod-clickable", "pm-review-resume");
		this.resume.addEventListener("click", () => {
			if (!this.saving && !this.modalEl.isConnected) this.open();
		});
	}

	onOpen(): void {
		this.resume.hide();
		this.renderer.load();
		this.render();
	}

	onClose(): void {
		this.renderer.unload();
		this.updateResume();
		this.contentEl.empty();
	}

	private updateResume(): void {
		const left = this.reviews.length - this.index;
		if (!left) this.resume.remove();
		else {
			this.resume.setText(`Review ${left} pending summar${left === 1 ? "y" : "ies"}`);
			this.resume.show();
		}
	}

	private next(written: boolean): void {
		const item = this.job.items[this.reviews[this.index].item];
		item.state = written ? "done" : "skipped";
		item.message = written ? "written after review" : "draft discarded";
		this.job.trigger("update");
		this.index++;
		if (!this.modalEl.isConnected) this.updateResume();
		else if (this.index >= this.reviews.length) this.close();
		else this.render();
	}

	private render(): void {
		const { file, markdown } = this.reviews[this.index];
		this.contentEl.empty();
		this.setTitle(`Review summary${this.reviews.length > 1 ? ` (${this.index + 1} of ${this.reviews.length})` : ""}`);
		this.contentEl.createDiv({
			cls: "pm-import-hint",
			text: `"${file.basename}" already has content. Choose what to do with the new summary.`,
		});
		const preview = this.contentEl.createDiv("pm-review-preview markdown-rendered");
		void MarkdownRenderer.render(this.app, markdown, preview, file.path, this.renderer);

		const apply = async (mode: "replace" | "append") => {
			if (this.saving) return;
			this.saving = true;
			try {
				await writeSummary(this.plugin, file, markdown, mode);
				this.next(true);
			} catch (e) {
				new Notice(String(e));
			} finally {
				this.saving = false;
			}
		};
		new Setting(this.contentEl)
			.addButton((b) => b.setButtonText("Discard").onClick(() => { if (!this.saving) this.next(false); }))
			.addButton((b) =>
				b.setButtonText("Copy").onClick(async () => {
					await navigator.clipboard.writeText(markdown);
					new Notice("Summary copied.");
				}),
			)
			.addButton((b) => b.setButtonText("Append to note").onClick(() => void apply("append")))
			.addButton((b) => destructiveButton(b).setButtonText("Replace note content").onClick(() => void apply("replace")));
	}
}

interface QueuedPaper {
	file: TFile;
	target: NonNullable<ReturnType<typeof resolveModel>>;
}

/** The papers of each summary job, by item index; papers can be added while the job runs. */
const queues = new WeakMap<Job, QueuedPaper[]>();

/** Adds papers to the running summary job, except those it is still working on. */
function addToQueue(plugin: PaperManagerPlugin, job: Job, queue: QueuedPaper[], papers: QueuedPaper[]): void {
	if (job.cancelled) {
		new Notice("The running summaries are being stopped. Try again in a moment.");
		return;
	}
	const open = new Set(queue.filter((_, i) => ["pending", "running", "review"].includes(job.items[i].state)).map((q) => q.file));
	const added = papers.filter((q) => !open.has(q.file));
	if (!added.length) {
		new Notice("Already in the summary queue.");
		return;
	}
	queue.push(...added);
	job.parallel = plugin.settings.summarizer.maxParallel;
	job.add(added.map((q) => readPaper(plugin.app, q.file, plugin.settings).title));
	new Notice(`Added ${added.length === 1 ? "1 paper" : `${added.length} papers`} to the running summaries.`);
}

export function summarizePapers(plugin: PaperManagerPlugin, files: TFile[]): void {
	const { app, settings } = plugin;
	if (files.length === 0) return;
	const active = plugin.jobs.running;
	const activeQueue = active ? queues.get(active) : undefined;
	if (active && !activeQueue) {
		new Notice("Another job is still running. Click its status bar entry to see it.");
		return;
	}
	const target = resolveModel(settings, settings.summarizer.model);
	if (!target) {
		noModelNotice(plugin, "summary");
		return;
	}

	const queue = files.map((file) => ({ file, target }));
	if (active && activeQueue) {
		addToQueue(plugin, active, activeQueue, queue);
		return;
	}

	const reviews: Review[] = [];
	const job = new Job(
		"Summarize",
		files.map((f) => readPaper(app, f, settings).title),
		async (i, running) => {
			const { file, target } = queue[i];
			const paper = readPaper(app, file, settings);
			const pdf = resolvePdf(app, paper);
			const fm = app.metadataCache.getFileCache(file)?.frontmatter;
			const arxivId = arxivIdOf(fm, paper.paperId, paper.url);
			let text = "";
			let truncated = false;
			let source = "";
			const warnings: string[] = [];

			// 1. arXiv HTML (cleaner than PDF text), unless the preprint is much older than the published paper.
			if (arxivId) {
				let useArxiv = true;
				running.progress(i, "checking the arXiv version…");
				try {
					const record = await arxivRecord(arxivId);
					const published = parsePublished(fm);
					if (record && published) {
						const gap = monthsBetween(record.updated, published);
						running.log(i, `arXiv ${record.id}: latest version ${record.version} from ${record.updated.toISOString().slice(0, 10)}; published ${localDate(published)}.`);
						if (gap > 6) {
							const warning = `arXiv ${record.version} is ${gap} months older than the published version; its content may differ`;
							warnings.push(warning);
							running.log(i, `${warning}.`, "warn");
							if (pdf) {
								useArxiv = false;
								running.log(i, "Using the PDF in your vault instead.");
							}
						}
					}
				} catch (e) {
					running.log(i, `Could not read the arXiv record: ${e instanceof Error ? e.message : String(e)}`, "warn");
				}
				if (useArxiv) {
					running.progress(i, "reading the arXiv HTML version…");
					try {
						const html = await arxivFullText(arxivId, settings.summarizer.maxChars);
						({ text, truncated } = html);
						source = `arXiv HTML (${html.from})`;
					} catch (e) {
						running.log(i, `${e instanceof Error ? e.message : String(e)}; trying the PDF.`, "warn");
					}
				}
			}

			// 2. The PDF in the vault.
			if (!text && pdf) {
				running.progress(i, "reading the PDF…");
				const fromPdf = await extractPdfText(app, pdf, settings.summarizer.maxChars);
				if (fromPdf.text.trim().length >= 500) {
					({ text, truncated } = fromPdf);
					source = `PDF (${pdf.path})`;
				} else running.log(i, `The PDF has almost no text (${fromPdf.text.trim().length} characters): scanned document?`, "warn");
			}

			// 3. Never from the abstract alone.
			if (!text) {
				throw new Error(
					!pdf && paper.pdfLink
						? `PDF not found: ${paper.pdfLink}`
						: pdf
							? "no full text: the PDF has no extractable text (scanned?) and there is no arXiv version"
							: "no full text: no PDF in the vault and no arXiv version. Attach the PDF and summarize again",
				);
			}
			running.log(i, `Full text from ${source}: ${text.length.toLocaleString()} characters${truncated ? " (cut off at the limit)" : ""}.`);
			running.progress(i, `waiting for ${target.model}…`);
			const answer = cleanAnswer(
				await chat(app, target.endpoint, target.model, buildMessages(await instructions(plugin), paper, text, truncated), {
					temperature: settings.summarizer.temperature,
					maxTokens: settings.summarizer.maxTokens,
					reasoning: settings.summarizer.reasoning,
					...running.llm(i),
				}),
			);

			if (await hasBody(plugin, file)) {
				reviews.push({ item: i, file, markdown: answer });
				return { state: "review", message: "ready for review (the note already has content)" };
			}
			await writeSummary(plugin, file, answer, "replace");
			const notes = [...warnings, truncated ? "paper text was cut off at the length limit" : ""].filter(Boolean);
			return { message: `written from ${source.startsWith("arXiv") ? "arXiv HTML" : "PDF"}${notes.length ? ` (${notes.join("; ")})` : ""}` };
		},
	);
	queues.set(job, queue);
	// Settings → Summarizer → Model: papers summarized at the same time.
	job.parallel = settings.summarizer.maxParallel;
	job.parallelUntil = files.length;
	job.reopen = () => new JobModal(app, job, () => plugin.jobs.dismiss()).open();
	job.on("finished", () => {
		const done = job.items.filter((item) => item.state === "done").length;
		new Notice(`Summaries: ${done} written, ${reviews.length} awaiting review${job.failed ? `, ${job.failed} failed (see the status bar entry)` : ""}.`);
		if (!job.failed) plugin.jobs.dismiss();
		if (reviews.length > 0) new ReviewModal(plugin, reviews, job).open();
	});
	plugin.jobs.start(job, { show: true });
}
