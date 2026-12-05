/**
 * Feature 8: smaller LLM tasks on papers, all using the task model (core/llm.ts taskModel):
 *
 * - Suggest tags: proposes tags (preferring tags already used in the library); the user picks
 *   which to add in a review dialog, paper by paper.
 * - Fill a property: for many papers at once, the model answers a question per paper (e.g.
 *   "Which datasets are used?") and the answer is written to a property — useful for comparison
 *   columns in the paper table.
 * - Rewrite a section: regenerates one section of a paper note with an instruction, shown for
 *   review before it replaces the section.
 */
import { editFrontmatter } from "../../core/frontmatter";
import { requireModel as requireAiModel } from "../../core/ai-gate";
import {
	App,
	Component,
	FuzzySuggestModal,
	MarkdownRenderer,
	MarkdownView,
	Modal,
	Notice,
	Setting,
	TFile,
	getFrontMatterInfo,
} from "obsidian";
import { JobModal } from "../../core/job-modal";
import { Job } from "../../core/jobs";
import { chat, chatJson, taskModel } from "../../core/llm";
import { isPaper, normalizeTag, readPaper, resolvePdf, toText, visibleTags, writeKey } from "../../core/paper";
import type PaperManagerPlugin from "../../main";
import { extractPdfText } from "../summarizer/pdf-text";

/** Title, abstract and the note's summary — enough context for tags and most properties. */
async function paperContext(app: App, plugin: PaperManagerPlugin, file: TFile, fullText: boolean): Promise<string> {
	const paper = readPaper(app, file, plugin.settings);
	const fm = app.metadataCache.getFileCache(file)?.frontmatter ?? {};
	const content = await app.vault.cachedRead(file);
	const body = content.slice(getFrontMatterInfo(content).contentStart);
	const parts = [
		`Title: ${paper.title}`,
		paper.authors.length ? `Authors: ${paper.authors.join(", ")}` : "",
		paper.year ? `Year: ${paper.year}` : "",
		typeof fm.abstract === "string" ? `Abstract: ${fm.abstract}` : "",
		body.trim() ? `Notes:\n${body.slice(0, 6000)}` : "",
	];
	if (fullText) {
		const pdf = resolvePdf(app, paper);
		if (pdf) parts.push(`Full text:\n${(await extractPdfText(app, pdf, plugin.settings.summarizer.maxChars)).text}`);
	}
	return parts.filter(Boolean).join("\n\n");
}

function requireModel(plugin: PaperManagerPlugin): boolean {
	return requireAiModel(plugin, "task");
}

function startJob(plugin: PaperManagerPlugin, job: Job): boolean {
	if (plugin.jobs.running) {
		new Notice("Another job is still running. Click its status bar entry to see it.");
		return false;
	}
	job.reopen = () => new JobModal(plugin.app, job, () => plugin.jobs.dismiss()).open();
	plugin.jobs.start(job, { show: true });
	return true;
}

// ---- Tags -------------------------------------------------------------------------------------

interface TagSuggestion {
	file: TFile;
	tags: string[];
}

class TagReviewModal extends Modal {
	private index = 0;

	constructor(
		private plugin: PaperManagerPlugin,
		private suggestions: TagSuggestion[],
	) {
		super(plugin.app);
	}

	onOpen(): void {
		this.render();
	}

	onClose(): void {
		this.contentEl.empty();
	}

	private render(): void {
		const { file, tags } = this.suggestions[this.index];
		const paper = readPaper(this.app, file, this.plugin.settings);
		const current = new Set(visibleTags(paper, this.plugin.settings).map((t) => t.toLowerCase()));
		this.contentEl.empty();
		this.setTitle(`Suggested tags${this.suggestions.length > 1 ? ` (${this.index + 1} of ${this.suggestions.length})` : ""}`);
		this.contentEl.createDiv({ cls: "pm-import-hint", text: paper.title });
		const chosen = new Set(tags.filter((t) => !current.has(t.toLowerCase())));
		const list = this.contentEl.createDiv("pm-tag-choices");
		for (const tag of tags) {
			const has = current.has(tag.toLowerCase());
			const label = list.createEl("label", { cls: "pm-tag-choice" });
			const box = label.createEl("input", { type: "checkbox" });
			box.checked = has || chosen.has(tag);
			box.disabled = has;
			box.addEventListener("change", () => (box.checked ? chosen.add(tag) : chosen.delete(tag)));
			label.createSpan({ text: `#${tag}${has ? " (already set)" : ""}` });
		}
		new Setting(this.contentEl)
			.addButton((b) => b.setButtonText("Skip").onClick(() => this.next()))
			.addButton((b) =>
				b
					.setButtonText("Add selected tags")
					.setCta()
					.onClick(async () => {
						if (chosen.size > 0) {
							await editFrontmatter(this.app, file, (fm: Record<string, unknown>) => {
								const key = writeKey(fm, this.plugin.settings.properties.tags);
								const existing = Array.isArray(fm[key]) ? (fm[key] as unknown[]).map(toText) : fm[key] ? [toText(fm[key])] : [];
								fm[key] = [...new Set([...existing, ...chosen])];
							});
						}
						this.next();
					}),
			);
	}

	private next(): void {
		this.index++;
		if (this.index >= this.suggestions.length) this.close();
		else this.render();
	}
}

export function suggestTags(plugin: PaperManagerPlugin, files: TFile[]): void {
	const { app } = plugin;
	if (files.length === 0 || !requireModel(plugin)) return;
	const counts = new Map<string, number>();
	for (const f of app.vault.getMarkdownFiles()) {
		if (!isPaper(app, f, plugin.settings)) continue;
		for (const t of visibleTags(readPaper(app, f, plugin.settings), plugin.settings)) counts.set(t, (counts.get(t) ?? 0) + 1);
	}
	const vocabulary = [...counts].sort((a, b) => b[1] - a[1]).slice(0, 400).map(([t, n]) => `${t} (${n})`).join(", ");
	const results: TagSuggestion[] = [];
	const job = new Job("Suggest tags", files.map((f) => readPaper(app, f, plugin.settings).title), async (i, run) => {
		const file = files[i];
		run.log(i, "Collecting the paper's title, abstract and summary…");
		const answer = await chatJson<{ tags?: string[] }>(app, plugin.settings, [
			{
				role: "system",
				content:
					`You assign topic tags to scientific papers in a researcher's library. Answer with JSON only: {"tags": ["…"]}.\n` +
					`Choose 3 to 6 tags. Strongly prefer tags from the existing vocabulary (with usage counts): ${vocabulary || "(empty)"}.\n` +
					`Only add a new tag if no existing one fits; new tags follow the vocabulary's style (lowercase, words joined with _). No '#'.`,
			},
			{ role: "user", content: await paperContext(app, plugin, file, false) },
		], { noReasoning: true, ...run.llm(i) });
		const tags = [...new Set((answer.tags ?? []).map((t) => normalizeTag(String(t)).replace(/\s+/g, "_")).filter(Boolean))];
		results.push({ file, tags });
		return { message: tags.map((t) => `#${t}`).join(" ") };
	});
	job.on("finished", () => {
		plugin.jobs.dismiss();
		if (results.length > 0) new TagReviewModal(plugin, results).open();
	});
	startJob(plugin, job);
}

// ---- Fill a property ---------------------------------------------------------------------------

class FillPropertyModal extends Modal {
	private property = "";
	private question = "";
	private fullText = false;
	private overwrite = false;
	private list = false;

	constructor(
		private plugin: PaperManagerPlugin,
		private files: TFile[],
	) {
		super(plugin.app);
	}

	onOpen(): void {
		this.setTitle(`Fill a property for ${this.files.length} paper${this.files.length === 1 ? "" : "s"}`);
		this.contentEl.createDiv({
			cls: "pm-import-hint",
			text: "The model answers your question for each paper and writes the answer into the property. Add the property as a column in the paper table to compare papers.",
		});
		new Setting(this.contentEl).setName("Property").addText((t) => t.setPlaceholder("e.g. datasets").onChange((v) => (this.property = v.trim())));
		new Setting(this.contentEl)
			.setName("Question")
			.addTextArea((t) => {
				t.setPlaceholder("e.g. Which datasets does the paper evaluate on? Answer with dataset names only.").onChange((v) => (this.question = v.trim()));
				t.inputEl.rows = 3;
				t.inputEl.addClass("pm-settings-wide");
			});
		new Setting(this.contentEl).setName("Answer is a list").setDesc("Store a list (e.g. several datasets) instead of one text.").addToggle((t) => t.onChange((v) => (this.list = v)));
		new Setting(this.contentEl)
			.setName("Read the full PDF")
			.setDesc("Off: title, abstract and your notes only (fast and cheap). On: the paper's full text.")
			.addToggle((t) => t.onChange((v) => (this.fullText = v)));
		new Setting(this.contentEl).setName("Overwrite existing values").addToggle((t) => t.onChange((v) => (this.overwrite = v)));
		new Setting(this.contentEl).addButton((b) =>
			b
				.setButtonText("Start")
				.setCta()
				.onClick(() => {
					if (!this.property || !this.question) {
						new Notice("Enter a property name and a question.");
						return;
					}
					this.close();
					this.run();
				}),
		);
	}

	private run(): void {
		const { app } = this.plugin;
		const { property, question, fullText, overwrite, list, files } = this;
		const job = new Job(`Fill "${property}"`, files.map((f) => readPaper(app, f, this.plugin.settings).title), async (i, run) => {
			const file = files[i];
			const existing: unknown = app.metadataCache.getFileCache(file)?.frontmatter?.[property];
			if (!overwrite && existing !== undefined && existing !== null && existing !== "") {
				return { state: "skipped", message: "already has a value" };
			}
			const answer = await chatJson<{ value?: unknown }>(app, this.plugin.settings, [
				{
					role: "system",
					content:
						`Answer a question about a scientific paper. Answer with JSON only: {"value": ${list ? '["…", "…"]' : '"…"'}}.\n` +
						`Be concise (a few words per item). If the paper does not say, use ${list ? "[]" : '""'}.`,
				},
				{ role: "user", content: `Question: ${question}\n\n${await paperContext(app, this.plugin, file, fullText)}` },
			], { noReasoning: !fullText, ...run.llm(i) });
			let value = answer.value;
			if (list) value = Array.isArray(value) ? value.map(toText) : value ? [toText(value)] : [];
			else value = Array.isArray(value) ? value.join(", ") : toText(value ?? "");
			await editFrontmatter(app, file, (fm: Record<string, unknown>) => {
				fm[property] = value;
			});
			return { message: Array.isArray(value) ? value.join(", ") : String(value) };
		});
		startJob(this.plugin, job);
	}

	onClose(): void {
		this.contentEl.empty();
	}
}

export function fillProperty(plugin: PaperManagerPlugin, files: TFile[]): void {
	if (files.length === 0 || !requireModel(plugin)) return;
	new FillPropertyModal(plugin, files).open();
}

// ---- Rewrite a section -------------------------------------------------------------------------

interface Section {
	heading: string;
	level: number;
	start: number; // line of the heading
	end: number; // first line after the section
}

function sectionsOf(app: App, file: TFile, lineCount: number): Section[] {
	const headings = app.metadataCache.getFileCache(file)?.headings ?? [];
	return headings.map((h, i) => {
		const next = headings.slice(i + 1).find((o) => o.level <= h.level);
		return { heading: h.heading, level: h.level, start: h.position.start.line, end: next ? next.position.start.line : lineCount };
	});
}

class SectionPicker extends FuzzySuggestModal<Section> {
	constructor(
		app: App,
		private sections: Section[],
		private onPick: (s: Section) => void,
	) {
		super(app);
		this.setPlaceholder("Which section should be rewritten?");
	}
	getItems(): Section[] {
		return this.sections;
	}
	getItemText(s: Section): string {
		return `${"#".repeat(s.level)} ${s.heading}`;
	}
	onChooseItem(s: Section): void {
		this.onPick(s);
	}
}

class RewriteModal extends Modal {
	private instruction = "Rewrite this section more precisely and completely, staying faithful to the paper.";
	private renderer = new Component();

	constructor(
		private plugin: PaperManagerPlugin,
		private file: TFile,
		private section: Section,
	) {
		super(plugin.app);
		this.modalEl.addClass("pm-import-modal");
	}

	onOpen(): void {
		this.renderer.load();
		this.setTitle(`Rewrite "${this.section.heading}"`);
		new Setting(this.contentEl).setName("Instruction").addTextArea((t) => {
			t.setValue(this.instruction).onChange((v) => (this.instruction = v));
			t.inputEl.rows = 3;
			t.inputEl.addClass("pm-settings-wide");
		});
		new Setting(this.contentEl).addButton((b) => b.setButtonText("Generate").setCta().onClick(() => void this.generate()));
	}

	onClose(): void {
		this.renderer.unload();
		this.contentEl.empty();
	}

	private async generate(): Promise<void> {
		const { app } = this.plugin;
		const target = taskModel(this.plugin.settings);
		if (!target) return;
		const lines = (await app.vault.read(this.file)).split("\n");
		const current = lines.slice(this.section.start, this.section.end).join("\n");
		this.contentEl.empty();
		this.contentEl.createDiv({ cls: "pm-import-wait", text: `Waiting for ${target.model}…` });
		try {
			const answer = await chat(app, target.endpoint, target.model, [
				{
					role: "system",
					content:
						"You edit one section of a researcher's markdown notes on a scientific paper. Answer with the complete new section only, starting with the same heading line, in markdown, no code fence. Stay faithful to the paper; never invent numbers.",
				},
				{
					role: "user",
					content: `Instruction: ${this.instruction}\n\nCurrent section:\n${current}\n\n${await paperContext(app, this.plugin, this.file, true)}`,
				},
			], { reasoning: this.plugin.settings.llm.taskReasoning });
			const text = answer.trim().replace(/^```(?:markdown|md)?\n([\s\S]*)\n```$/, "$1").trim();
			this.review(text);
		} catch (e) {
			this.contentEl.empty();
			this.contentEl.createDiv({ cls: "pm-import-hint", text: `Failed: ${e instanceof Error ? e.message : String(e)}` });
		}
	}

	private review(text: string): void {
		this.contentEl.empty();
		const preview = this.contentEl.createDiv("pm-review-preview markdown-rendered");
		void MarkdownRenderer.render(this.app, text, preview, this.file.path, this.renderer);
		new Setting(this.contentEl)
			.addButton((b) => b.setButtonText("Discard").onClick(() => this.close()))
			.addButton((b) => b.setButtonText("Try again").onClick(() => void this.generate()))
			.addButton((b) =>
				b
					.setButtonText("Replace section")
					.setCta()
					.onClick(async () => {
						const { start, end, heading } = this.section;
						await this.app.vault.process(this.file, (data) => {
							const lines = data.split("\n");
							// Guard against edits made meanwhile: the heading must still be where it was.
							if (!lines[start]?.includes(heading)) throw new Error("The note changed meanwhile; generate again.");
							lines.splice(start, end - start, ...text.split("\n"), ...(end < lines.length ? [""] : []));
							return lines.join("\n");
						});
						this.close();
					}),
			);
	}
}

export async function rewriteSection(plugin: PaperManagerPlugin, file: TFile): Promise<void> {
	if (!requireModel(plugin)) return;
	const lineCount = (await plugin.app.vault.cachedRead(file)).split("\n").length;
	const sections = sectionsOf(plugin.app, file, lineCount);
	if (sections.length === 0) {
		new Notice("This note has no headings to rewrite.");
		return;
	}
	new SectionPicker(plugin.app, sections, (s) => new RewriteModal(plugin, file, s).open()).open();
}

export function registerLlmTools(plugin: PaperManagerPlugin): void {
	const { app } = plugin;
	const activePaper = () => {
		const file = app.workspace.getActiveViewOfType(MarkdownView)?.file ?? app.workspace.getActiveFile();
		return file && isPaper(app, file, plugin.settings) ? file : null;
	};
	plugin.addCommand({
		id: "suggest-tags",
		name: "Suggest tags for the current paper (LLM)",
		checkCallback: (checking) => {
			const file = activePaper();
			if (!file) return false;
			if (!checking) suggestTags(plugin, [file]);
			return true;
		},
	});
	plugin.addCommand({
		id: "fill-property",
		name: "Fill a property of the current paper (LLM)",
		checkCallback: (checking) => {
			const file = activePaper();
			if (!file) return false;
			if (!checking) fillProperty(plugin, [file]);
			return true;
		},
	});
	plugin.addCommand({
		id: "rewrite-section",
		name: "Rewrite a section of the current paper note (LLM)",
		checkCallback: (checking) => {
			const file = activePaper();
			if (!file) return false;
			if (!checking) void rewriteSection(plugin, file);
			return true;
		},
	});
}

