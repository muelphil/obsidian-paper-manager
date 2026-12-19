/**
 * "Delete paper": removes a paper note and its PDF, and turns every link to the paper in other notes
 * into plain text (the display text stays, e.g. "[[note|Friel et al. (2024)]]" → "Friel et al. (2024)").
 * Files go to the trash configured in Obsidian (Files & links → Deleted files). A PDF that another note
 * also links to is kept.
 */
import { App, Modal, Notice, Setting, TFile, getLinkpath } from "obsidian";
import { isPaper, readPaper, resolvePdf } from "../../core/paper";
import { destructiveButton } from "../../core/ui";
import type PaperManagerPlugin from "../../main";

const WIKILINK = /(!?)\[\[([^\]|#^]+)((?:[#^][^\]|]*)?)(?:\|([^\]]*))?\]\]/g;
const MDLINK = /(!?)\[([^\]]*)\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g;

/** Notes (other than the paper itself) that link to or embed the file. */
function linkingNotes(app: App, target: TFile, except: TFile[] = []): TFile[] {
	return Object.entries(app.metadataCache.resolvedLinks)
		.filter(([source, targets]) => targets[target.path] && !except.some((e) => e.path === source))
		.map(([source]) => app.vault.getAbstractFileByPath(source))
		.filter((f): f is TFile => f instanceof TFile);
}

/** Replaces links to `target` in `source` by their display text (embeds are removed). */
export async function unlinkIn(app: App, source: TFile, target: TFile): Promise<number> {
	let count = 0;
	const resolves = (link: string) => app.metadataCache.getFirstLinkpathDest(getLinkpath(link.trim()), source.path)?.path === target.path;
	await app.vault.process(source, (data) =>
		data
			.replace(WIKILINK, (all, embed: string, link: string, _sub: string, alias: string | undefined) => {
				if (!resolves(link)) return all;
				count++;
				if (embed) return "";
				return alias ?? link.split("/").pop()?.replace(/\.md$/, "") ?? link;
			})
			.replace(MDLINK, (all, embed: string, text: string, href: string) => {
				if (/^[a-z]+:/i.test(href)) return all; // external link
				if (!resolves(decodeURIComponent(href))) return all;
				count++;
				return embed ? "" : text;
			}),
	);
	return count;
}

class DeletePaperModal extends Modal {
	constructor(
		private plugin: PaperManagerPlugin,
		private file: TFile,
	) {
		super(plugin.app);
	}

	onOpen(): void {
		const { app } = this.plugin;
		const paper = readPaper(app, this.file, this.plugin.settings);
		const pdf = resolvePdf(app, paper);
		const pdfShared = pdf ? linkingNotes(app, pdf, [this.file]).length > 0 : false;
		const notes = linkingNotes(app, this.file, [this.file]);
		this.setTitle("Delete paper");
		const list = this.contentEl.createEl("ul", { cls: "pm-delete-list" });
		list.createEl("li", { text: `Paper note: ${this.file.path}` });
		if (pdf && !pdfShared) list.createEl("li", { text: `PDF: ${pdf.path} (also deleted)` });
		else if (pdf) list.createEl("li", { text: `PDF: ${pdf.path} — kept, other notes link to it` });
		else list.createEl("li", { text: "No PDF linked." });
		list.createEl("li", {
			text:
				notes.length === 0
					? "No other note links to this paper."
					: `Links in ${notes.length} note${notes.length === 1 ? "" : "s"} become plain text (their display text stays): ${notes
							.slice(0, 5)
							.map((n) => n.basename)
							.join(", ")}${notes.length > 5 ? ", …" : ""}`,
		});
		this.contentEl.createDiv({
			cls: "pm-import-hint",
			text: "Files are moved to the trash set in Obsidian (Settings → Files and links → Deleted files).",
		});
		new Setting(this.contentEl)
			.addButton((b) => b.setButtonText("Cancel").onClick(() => this.close()))
			.addButton((b) =>
				destructiveButton(b)
					.setButtonText(pdf && !pdfShared ? "Delete note and PDF" : "Delete note")
					.onClick(async () => {
						this.close();
						let links = 0;
						for (const note of notes) links += await unlinkIn(app, note, this.file);
						if (pdf && !pdfShared) await app.fileManager.trashFile(pdf);
						await app.fileManager.trashFile(this.file);
						new Notice(`Deleted "${paper.title}"${pdf && !pdfShared ? " and its PDF" : ""}; ${links} link${links === 1 ? "" : "s"} turned into text.`);
					}),
			);
	}

	onClose(): void {
		this.contentEl.empty();
	}
}

export function deletePaper(plugin: PaperManagerPlugin, file: TFile): void {
	new DeletePaperModal(plugin, file).open();
}

export function registerDeletePaper(plugin: PaperManagerPlugin): void {
	const { app } = plugin;
	plugin.registerEvent(
		app.workspace.on("file-menu", (menu, file) => {
			if (!(file instanceof TFile) || !isPaper(app, file, plugin.settings)) return;
			menu.addItem((item) =>
				item
					.setSection("danger")
					.setTitle("Delete paper (note and PDF)")
					.setIcon("trash-2")
					.setWarning(true)
					.onClick(() => deletePaper(plugin, file)),
			);
		}),
	);
	plugin.addCommand({
		id: "delete-paper",
		name: "Delete the current paper (note and PDF)",
		checkCallback: (checking) => {
			const file = app.workspace.getActiveFile();
			if (!file || !isPaper(app, file, plugin.settings)) return false;
			if (!checking) deletePaper(plugin, file);
			return true;
		},
	});
}
