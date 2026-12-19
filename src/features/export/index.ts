/**
 * Export of selected papers through Liquid templates: built-in templates plus the user's own
 * (Settings → Export). The result can be edited in the dialog, copied, or saved as a note.
 *
 * Template variable: papers (list, table order). Each paper has: title, authors (list),
 * authorsText, year, shortcut, reference, bibtex, citekey, url, link ([[note|shortcut]]), path,
 * status, rating, tags (list), collection, abstract, summary (text of the note's summary callout,
 * or its first paragraph), body (note content without properties), fm (all properties).
 * Also: today (YYYY-MM-DD), count.
 */
import { App, Modal, Notice, Setting, TFile, getFrontMatterInfo, normalizePath } from "obsidian";
import { Liquid } from "liquidjs";
import { collectionName, collectionOf } from "../../core/collections";
import { readPaper, shortcut, visibleTags } from "../../core/paper";
import { folderSuggest } from "../../core/suggest";
import type PaperManagerPlugin from "../../main";
import { allCitekeys, bibtexForFile } from "../bibtex/library";
import { formatReference } from "../reference/reference";

const engine = new Liquid({ jsTruthy: true });

export const BUILT_IN_TEMPLATES: { name: string; template: string }[] = [
	{
		name: "Summaries for sharing",
		template: `{% for p in papers -%}
### {{ p.title }}{% if p.year %} ({{ p.year }}){% endif %}

{{ p.authorsText }}{% if p.url %} — {{ p.url }}{% endif %}

{{ p.summary }}

{% endfor -%}`,
	},
	{
		name: "Reading list with links",
		template: `{% for p in papers -%}
- [ ] {{ p.link }} — {{ p.title }}
{% endfor -%}`,
	},
	{
		name: "References",
		template: `{% for p in papers -%}
{{ p.reference }}
{% endfor -%}`,
	},
	{
		name: "BibTeX",
		template: `{% for p in papers -%}
{{ p.bibtex }}

{% endfor -%}`,
	},
	{
		name: "Table",
		template: `| Paper | Year | Status | Summary |
| --- | --- | --- | --- |
{% for p in papers -%}
| {{ p.link | replace: "|", "\\|" }} | {{ p.year }} | {{ p.status }} | {{ p.summary | replace: "|", "/" | newline_to_br | strip_newlines }} |
{% endfor -%}`,
	},
];

/** Text of the first [!summary] (or [!abstract]) callout, else the first paragraph. */
export function summaryOf(body: string): string {
	const lines = body.split("\n");
	const start = lines.findIndex((l) => /^>\s*\[!(summary|abstract|tldr)\]/i.test(l));
	if (start >= 0) {
		const out: string[] = [];
		const title = lines[start].replace(/^>\s*\[![^\]]+\][+-]?\s*/, "").trim();
		if (title) out.push(title);
		for (let i = start + 1; i < lines.length && lines[i].startsWith(">"); i++) {
			out.push(lines[i].replace(/^>\s?/, ""));
		}
		return out.join("\n").trim();
	}
	return (
		body
			.split(/\n\s*\n/)
			.map((p) => p.trim())
			.find((p) => p && !p.startsWith("#")) ?? ""
	);
}

export async function paperVariables(app: App, plugin: PaperManagerPlugin, file: TFile, sourcePath: string, keys = allCitekeys(app, plugin.settings)) {
	const paper = readPaper(app, file, plugin.settings);
	const content = await app.vault.cachedRead(file);
	const body = content.slice(getFrontMatterInfo(content).contentStart).trim();
	const fm = (app.metadataCache.getFileCache(file)?.frontmatter ?? {}) as Record<string, unknown>;
	const bibtex = bibtexForFile(app, plugin.settings, file, keys);
	const short = shortcut(paper);
	return {
		title: paper.title,
		authors: paper.authors,
		authorsText: paper.authors.join(", "),
		year: paper.year,
		shortcut: short,
		reference: formatReference(paper),
		bibtex,
		citekey: /^@\w+\s*\{\s*([^,\s]+)/.exec(bibtex)?.[1] ?? "",
		url: paper.url,
		link: app.fileManager.generateMarkdownLink(file, sourcePath, undefined, short || undefined),
		path: file.path,
		status: paper.status,
		rating: paper.rating,
		tags: visibleTags(paper, plugin.settings),
		collection: collectionName(collectionOf(file, plugin.settings)),
		abstract: typeof fm.abstract === "string" ? fm.abstract : "",
		summary: summaryOf(body),
		body,
		fm,
	};
}

export async function renderExport(app: App, plugin: PaperManagerPlugin, files: TFile[], template: string, sourcePath = ""): Promise<string> {
	const papers = [];
	const keys = allCitekeys(app, plugin.settings);
	for (const f of files) papers.push(await paperVariables(app, plugin, f, sourcePath, keys));
	const today = new Date().toISOString().slice(0, 10);
	return String(await engine.parseAndRender(template, { papers, count: papers.length, today })).trim() + "\n";
}

export class ExportModal extends Modal {
	private templateIndex = 0;
	private output!: HTMLTextAreaElement;
	private target = "";
	private revision = 0;
	private rendered = "";
	private error!: HTMLElement;

	constructor(
		private plugin: PaperManagerPlugin,
		private files: TFile[],
	) {
		super(plugin.app);
		this.modalEl.addClass("pm-import-modal");
		const stamp = new Date().toISOString().slice(0, 16).replace("T", " ").replace(":", "");
		this.target = `Paper export ${stamp}.md`;
	}

	private get templates() {
		return [...this.plugin.settings.export.templates.filter((t) => t.name && t.template), ...BUILT_IN_TEMPLATES];
	}

	onOpen(): void {
		this.setTitle(`Export ${this.files.length} paper${this.files.length === 1 ? "" : "s"}`);
		new Setting(this.contentEl)
			.setName("Template")
			.setDesc("Add your own templates under Settings → Paper Manager++ → Notes, links & export.")
			.addDropdown((d) => {
				for (const [i, template] of this.templates.entries()) d.addOption(String(i), template.name);
				d.setValue("0").onChange((v) => {
					this.templateIndex = Number(v);
					void this.update();
				});
			});
		this.output = this.contentEl.createEl("textarea", { cls: "pm-import-text pm-export-output" });
		this.output.rows = 16;
		this.error = this.contentEl.createDiv({ cls: "pm-import-hint", attr: { role: "alert" } });
		new Setting(this.contentEl)
			.setName("Save as note")
			.addText((t) => {
				folderSuggest(this.app, t.inputEl);
				t.setValue(this.target).onChange((v) => (this.target = v.trim()));
				t.inputEl.addClass("pm-settings-wide");
			})
			.addButton((b) => b.setButtonText("Save note").onClick(() => void this.save().catch((e) => new Notice(String(e)))))
			.addButton((b) =>
				b
					.setButtonText("Copy")
					.setCta()
					.onClick(async () => {
						await navigator.clipboard.writeText(this.output.value);
						new Notice("Export copied.");
						this.close();
					}),
			);
		void this.update();
	}

	private async update(): Promise<void> {
		const revision = ++this.revision;
		const buttons = this.contentEl.querySelectorAll("button");
		buttons.forEach((b) => (b.disabled = true));
		this.output.disabled = true;
		this.output.value = "";
		this.error.empty();
		try {
			const text = await renderExport(this.app, this.plugin, this.files, this.templates[this.templateIndex].template, this.target);
			if (revision !== this.revision) return;
			this.output.value = this.rendered = text;
			this.output.disabled = false;
			buttons.forEach((b) => (b.disabled = false));
		} catch (e) {
			if (revision === this.revision) this.error.setText(`Export failed: ${e instanceof Error ? e.message : String(e)}`);
		}
	}

	private async save(): Promise<void> {
		if (this.output.disabled) return;
		const revision = this.revision;
		let path = normalizePath(this.target || "Paper export.md");
		if (!path.endsWith(".md")) path += ".md";
		if (this.app.vault.getAbstractFileByPath(path)) {
			new Notice(`"${path}" already exists.`);
			return;
		}
		const folder = path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : "";
		if (folder && !this.app.vault.getAbstractFileByPath(folder)) await this.app.vault.createFolder(folder);
		// Links are generated relative to the new note.
		const template = this.templates[this.templateIndex];
		const content =
			this.output.value === this.rendered
				? await renderExport(this.app, this.plugin, this.files, template.template, path)
				: this.output.value;
		if (revision !== this.revision) return;
		const file = await this.app.vault.create(path, content);
		this.close();
		await this.app.workspace.getLeaf("tab").openFile(file);
	}

	onClose(): void {
		this.revision++;
		this.contentEl.empty();
	}
}

export function openExport(plugin: PaperManagerPlugin, files: TFile[]): void {
	if (files.length === 0) {
		new Notice("No papers selected.");
		return;
	}
	new ExportModal(plugin, files).open();
}
