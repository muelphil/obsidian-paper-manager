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

/** Notes (other than the paper itself) that link to or embed the file. */
function linkingNotes(app: App, target: TFile, except: TFile[] = []): TFile[] {
	return Object.entries(app.metadataCache.resolvedLinks)
		.filter(([source, targets]) => targets[target.path] && !except.some((e) => e.path === source))
		.map(([source]) => app.vault.getAbstractFileByPath(source))
		.filter((f): f is TFile => f instanceof TFile);
}

/** Only rewrite links Obsidian parsed in the body, at the exact positions previewed. */
function references(app: App, source: TFile, target: TFile) {
	const cache = app.metadataCache.getFileCache(source);
	const refs = [
		...(cache?.links ?? []).map((ref) => ({ ref, embed: false })),
		...(cache?.embeds ?? []).map((ref) => ({ ref, embed: true })),
	];
	return refs.filter(({ ref }) => app.metadataCache.getFirstLinkpathDest(getLinkpath(ref.link), source.path) === target)
		.map(({ ref, embed }) => ({
			start: ref.position.start.offset, end: ref.position.end.offset, original: ref.original, embed,
			text: embed ? "" : ref.displayText ?? target.basename,
		})).sort((a, b) => b.start - a.start);
}

type Plan = { source: TFile; changes: ReturnType<typeof references>; modified: number };

function unlink(data: string, plan: Plan): string {
	for (const { start, end, original, text } of plan.changes) {
		if (data.slice(start, end) !== original) throw new Error("References changed in " + plan.source.path + ". Reopen Delete paper.");
		data = data.slice(0, start) + text + data.slice(end);
	}
	return data;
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
		const plans = notes.map((source) => ({
			source, modified: source.stat.mtime, changes: references(app, source, this.file),
		}));
		const changes = plans.flatMap((plan) => plan.changes);
		const embeds = changes.filter((change) => change.embed).length;
		const links = changes.length - embeds;
		this.contentEl.createEl("p", { text: `Links converted to plain text: ${links}. Embeds removed: ${embeds}. Property links are left unchanged.` });
		if (changes.length) {
			const preview = this.contentEl.createEl("details");
			preview.createEl("summary", { text: "Preview affected references" });
			for (const plan of plans) {
				for (const change of plan.changes) {
					preview.createDiv({ text: `${plan.source.path} · ${change.original} → ${change.embed ? "removed" : change.text}` });
				}
			}
		}
		const modified = this.file.stat.mtime;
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
						try {
							if (modified !== this.file.stat.mtime || (pdf && !pdfShared && linkingNotes(app, pdf, [this.file]).length)) {
								throw new Error("The paper or PDF references changed. Reopen Delete paper.");
							}
							const current = linkingNotes(app, this.file, [this.file]);
							if (current.length !== notes.length || plans.some((p) => p.modified !== p.source.stat.mtime || !current.includes(p.source))) {
								throw new Error("The referring notes changed. Reopen Delete paper.");
							}
							const edits = plans.filter((plan) => plan.changes.length);
							for (const plan of edits) unlink(await app.vault.read(plan.source), plan);
							for (const plan of edits) await app.vault.process(plan.source, (data) => unlink(data, plan));
							if (pdf && !pdfShared) await app.fileManager.trashFile(pdf);
							await app.fileManager.trashFile(this.file);
							new Notice(`Deleted "${paper.title}". Converted ${links} links and removed ${embeds} embeds.`);
						} catch (e) {
							new Notice(String(e));
						}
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
