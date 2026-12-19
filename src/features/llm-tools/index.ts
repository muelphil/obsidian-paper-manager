/**
 * Feature 8: smaller LLM tasks on papers, all using the task model (core/llm.ts taskModel):
 *
 * - Suggest tags: proposes tags (preferring tags already used in the library); the user picks
 *   which to add in a review dialog, paper by paper.
 * - Fill a property: for many papers at once, the model answers a question per paper (e.g.
 *   "Which datasets are used?") and the answer is written to a property — useful for comparison
 *   columns in the paper table.
 * - Add or rewrite a section: generates a draft for review before changing the note.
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
					.setDisabled(!chosen.size)
					.setCta()
					.onClick(async () => {
						if (!chosen.size) return;
						await editFrontmatter(this.app, file, (fm: Record<string, unknown>) => {
							const key = writeKey(fm, this.plugin.settings.properties.tags);
							const existing = Array.isArray(fm[key]) ? (fm[key] as unknown[]).map(toText) : fm[key] ? [toText(fm[key])] : [];
							fm[key] = [...new Set([...existing, ...chosen])];
						});
						this.next();
					}),
			);
		list.addEventListener("change", () => {
			const add = this.contentEl.querySelector<HTMLButtonElement>("button.mod-cta");
			if (add) add.disabled = !chosen.size;
		});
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

// ---- Add or rewrite a section ------------------------------------------------------------------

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

class SectionModal extends Modal {
	private instruction = "Rewrite this section more precisely and completely, staying faithful to the paper.";
	private renderer = new Component();
	private title = "Example";
	private after = -1;

	constructor(
		private plugin: PaperManagerPlugin,
		private file: TFile,
		private section?: Section,
		private original = "",
	) {
		super(plugin.app);
		if (!section) this.instruction = "Use concrete examples from the paper to explain what the method does and how it works. Walk through the input, the steps and the outcome. Include only details supported by the paper.";
		this.modalEl.addClass("pm-import-modal", "pm-section-editor");
	}

	onOpen(): void {
		this.renderer.load();
		this.edit();
	}

	private edit(error?: string): void {
		this.contentEl.empty();
		this.setTitle(this.section ? `Rewrite "${this.section.heading}"` : "Add a section");
		if (error) this.contentEl.createDiv({ cls: "pm-import-hint", text: error });
		if (!this.section) {
			new Setting(this.contentEl).setName("Heading").setDesc("Added as a level 2 heading (##).").addText((t) => {
				t.setValue(this.title).onChange((value) => (this.title = value));
				t.inputEl.select();
			});
			const headings = this.app.metadataCache.getFileCache(this.file)?.headings ?? [];
			new Setting(this.contentEl).setName("Insert").addDropdown((d) => {
				d.addOption("-1", "At the end of the note");
				for (const h of headings) {
					if (h.level === 2) d.addOption(String(h.position.start.line), `After ${h.heading}`);
				}
				d.setValue(String(this.after)).onChange((value) => (this.after = Number(value)));
			});
			const paper = readPaper(this.app, this.file, this.plugin.settings);
			this.contentEl.createDiv({
				cls: "pm-import-hint",
				text: resolvePdf(this.app, paper)
					? "The model uses the linked PDF and note. Review the draft before adding it."
					: "No PDF is available. The model can only use the note and its metadata. Review the draft before adding it.",
			});
		}
		new Setting(this.contentEl).setClass("pm-section-instruction").setName("Instruction").addTextArea((t) => {
			t.setValue(this.instruction).onChange((v) => (this.instruction = v));
			t.inputEl.rows = 4;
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
		const heading = this.title.replace(/^\s*#+\s*/, "").trim();
		if (!this.section && !heading) {
			new Notice("Enter a heading.");
			return;
		}
		this.contentEl.empty();
		this.contentEl.createDiv({ cls: "pm-import-wait", text: `Waiting for ${target.model}…` });
		try {
			const source = await app.vault.read(this.file);
			if (this.section && source !== this.original) throw new Error("The note changed. Reopen Rewrite a section to use the latest text.");
			const current = this.section
				? source.split("\n").slice(this.section.start, this.section.end).join("\n")
				: "";
			if (!this.section) {
				const sections = sectionsOf(app, this.file, source.split("\n").length);
				if (sections.some((s) => s.level === 2 && s.heading.toLowerCase() === heading.toLowerCase())) {
					this.edit("That section already exists. Choose another heading or use Rewrite a section.");
					return;
				}
				this.original = source;
			}
			const answer = await chat(app, target.endpoint, target.model, [
				{
					role: "system",
					content: this.section
						? "You edit one section of a researcher's markdown notes on a scientific paper. Answer with the complete new section only, starting with the same heading line, in markdown, no code fence. Stay faithful to the paper; never invent numbers."
						: "Draft one new section of a paper note. Return only the Markdown body without a heading, frontmatter or wrapping code fence. Use the supplied sources. Never invent examples, numbers or details. If evidence is insufficient, say what is missing.",
				},
				{
					role: "user",
					content: `Instruction: ${this.instruction}\n\n${this.section ? "Current section:\n" + current : "New heading: " + heading}\n\n${await paperContext(app, this.plugin, this.file, true)}`,
				},
			], { reasoning: this.plugin.settings.llm.taskReasoning });
			const text = answer.trim().replace(/^```(?:markdown|md)?\n([\s\S]*)\n```$/, "$1").trim();
			const body = this.section ? text : text.replace(/^#{1,2}[ \t]+[^\n]*\n?/, "").trim();
			if (!body) throw new Error("The model returned an empty section.");
			this.review(this.section ? body : `## ${heading}\n\n${body}`);
		} catch (e) {
			this.edit(`Failed: ${e instanceof Error ? e.message : String(e)}`);
		}
	}

	private review(text: string): void {
		this.contentEl.empty();
		const preview = this.contentEl.createDiv("pm-review-preview markdown-rendered");
		void MarkdownRenderer.render(this.app, text, preview, this.file.path, this.renderer);
		new Setting(this.contentEl)
			.addButton((b) => b.setButtonText("Discard").onClick(() => this.close()))
			.addButton((b) => b.setButtonText("Edit instruction").onClick(() => this.edit()))
			.addButton((b) => b.setButtonText("Try again").onClick(() => void this.generate()))
			.addButton((b) =>
				b
					.setButtonText(this.section ? "Replace section" : "Add section")
					.setCta()
					.onClick(async () => {
						if (!this.section) {
							b.setDisabled(true);
							try {
								await this.insert(text);
								this.close();
							} catch (e) {
								this.after = -1;
								this.edit(e instanceof Error ? e.message : String(e));
							}
							return;
						}
						const { start, end } = this.section;
						let conflict: string | undefined;
						b.setDisabled(true);
						try {
							await this.app.vault.process(this.file, (data) => {
								if (data !== this.original) {
									conflict = data;
									throw new Error("The note changed. Your draft is still here. Reopen Rewrite a section to use the latest text.");
								}
								const eol = data.includes("\r\n") ? "\r\n" : "\n";
								const lines = data.split(eol);
								lines.splice(start, end - start, ...text.split(/\r?\n/), ...(end < lines.length ? [""] : []));
								return lines.join(eol);
							});
							this.close();
						} catch (e) {
							this.contentEl.createEl("p", { text: e instanceof Error ? e.message : String(e), attr: { role: "alert" } });
							if (conflict !== undefined) this.showChanges(conflict);
						}
					}),
			);
	}

	private showChanges(current: string): void {
		const before = this.original.split("\n");
		const after = current.split("\n");
		let start = 0;
		while (start < before.length && before[start] === after[start]) start++;
		while (before.length > start && after.length > start && before[before.length - 1] === after[after.length - 1]) {
			before.pop();
			after.pop();
		}
		const changes = this.contentEl.createEl("details");
		changes.createEl("summary", { text: `Show changes from line ${start + 1}` });
		for (const [label, lines] of [["Before", before], ["Now", after]] as const) {
			changes.createEl("strong", { text: label });
			changes.createEl("pre", { text: lines.slice(start).join("\n") || "(empty)" });
		}
	}

	private async insert(text: string): Promise<void> {
		await this.app.vault.process(this.file, (data) => {
			if (data !== this.original) throw new Error("The note changed. Check the insertion point and generate again.");
			const eol = data.includes("\r\n") ? "\r\n" : "\n";
			const lines = data.split(eol);
			const section = sectionsOf(this.app, this.file, lines.length).find((s) => s.start === this.after && s.level === 2);
			if (this.after !== -1 && !section) throw new Error("The selected heading changed. Choose where to insert the section again.");
			const end = section?.end ?? lines.length;
			const before = lines.slice(0, end).join(eol);
			const after = lines.slice(end).join(eol);
			const gap = !before || before.endsWith(eol + eol) ? "" : before.endsWith(eol) ? eol : eol + eol;
			return before + gap + text.replace(/\r?\n/g, eol) + eol + (after ? eol + after : "");
		});
	}
}

export function addSection(plugin: PaperManagerPlugin, file: TFile): void {
	if (requireModel(plugin)) new SectionModal(plugin, file).open();
}

export async function rewriteSection(plugin: PaperManagerPlugin, file: TFile): Promise<void> {
	if (!requireModel(plugin)) return;
	const original = await plugin.app.vault.read(file);
	const lineCount = original.split("\n").length;
	const sections = sectionsOf(plugin.app, file, lineCount);
	if (sections.length === 0) {
		new Notice("This note has no headings to rewrite.");
		return;
	}
	new SectionPicker(plugin.app, sections, (s) => new SectionModal(plugin, file, s, original).open()).open();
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
		id: "add-section",
		name: "Add a section to the current paper note (LLM)",
		checkCallback: (checking) => {
			const file = activePaper();
			if (!file) return false;
			if (!checking) addSection(plugin, file);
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

