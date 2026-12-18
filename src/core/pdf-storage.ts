import { App, Modal, Notice, Setting, TFile, TFolder, normalizePath } from "obsidian";
import type PaperManagerPlugin from "../main";
import { editFrontmatter } from "./frontmatter";
import { isPaper, parseWikilink, propKeys, readPaper, resolvePdf } from "./paper";
import type { ImportSettings, PaperManagerSettings } from "./settings";
import { folderSuggest } from "./suggest";

type Storage = Pick<ImportSettings, "pdfBesideNote" | "pdfFolder">;

export function pdfFolderFor(storage: Storage, noteFolder: string): string {
	const path = (storage.pdfBesideNote ? noteFolder : storage.pdfFolder).replace(/\/+$/, "");
	return path && path !== "/" ? normalizePath(path) : "";
}

export function freePdfPath(app: App, folder: string, name: string): string {
	const prefix = folder ? folder + "/" : "";
	let path = prefix + name + ".pdf";
	for (let i = 2; app.vault.getAbstractFileByPath(path); i++) path = prefix + name + " " + i + ".pdf";
	return path;
}

interface Attachment {
	pdf: TFile;
	notes: Map<TFile, string>;
}

/** Resolve owners before any renames, while all original paths still resolve. */
export function paperAttachments(app: App, settings: PaperManagerSettings): Attachment[] {
	const attachments = new Map<TFile, Attachment>();
	for (const file of app.vault.getMarkdownFiles()) {
		if (!isPaper(app, file, settings)) continue;
		const paper = readPaper(app, file, settings);
		const pdf = resolvePdf(app, paper);
		if (!paper.pdfLink || pdf?.extension.toLowerCase() !== "pdf") continue;
		const attachment = attachments.get(pdf) ?? { pdf, notes: new Map<TFile, string>() };
		attachment.notes.set(file, paper.pdfLink);
		attachments.set(pdf, attachment);
	}
	return [...attachments.values()];
}

export async function moveAttachment(app: App, settings: PaperManagerSettings, attachment: Attachment, folder: string): Promise<void> {
	const { pdf, notes } = attachment;
	if (!app.vault.getFileByPath(pdf.path)) throw new Error("The PDF no longer exists.");
	if (folder && !app.vault.getAbstractFileByPath(folder)) await app.vault.createFolder(folder);
	const path = freePdfPath(app, folder, pdf.basename);
	await app.fileManager.renameFile(pdf, path);
	// Obsidian may leave plain paths or links untouched when automatic link updates are off.
	for (const [file, previous] of notes) {
		await editFrontmatter(app, file, (fm) => {
			for (const key of propKeys(settings.properties.pdf)) {
				const value = fm[key];
				if (typeof value !== "string" || parseWikilink(value).path !== previous) continue;
				fm[key] = value.replace(previous, () => path);
				break;
			}
		});
	}
}

function movePlan(attachments: Attachment[], storage: Storage) {
	const moves: { attachment: Attachment; folder: string }[] = [];
	let shared = 0;
	for (const attachment of attachments) {
		const destinations = new Set([...attachment.notes.keys()].map((file) => pdfFolderFor(storage, file.parent?.path ?? "")));
		if (destinations.size !== 1) {
			shared++;
			continue;
		}
		const [folder] = destinations;
		if (attachment.pdf.parent?.path !== (folder || "/")) moves.push({ attachment, folder });
	}
	return { moves, shared };
}

/** Stage folder edits until the user applies the destination and the displayed move count. */
export class PdfStorageModal extends Modal {
	private static moving = false;

	constructor(private plugin: PaperManagerPlugin, private refresh: () => void) {
		super(plugin.app);
	}

	onOpen(): void {
		if (PdfStorageModal.moving) {
			new Notice("PDFs are still moving. Wait for the move to finish before changing storage.");
			this.close();
			return;
		}
		this.setTitle("PDF storage");
		const settings = this.plugin.settings;
		const storage: Storage = { pdfBesideNote: settings.import.pdfBesideNote, pdfFolder: settings.import.pdfFolder || "/" };
		const attachments = paperAttachments(this.app, settings);
		const location = new Setting(this.contentEl).setName("Save PDFs");
		const folder = new Setting(this.contentEl).setName("Shared folder").setDesc("Use / for the vault root.");
		const preview = this.contentEl.createDiv("pm-import-hint");
		const buttons = this.contentEl.createDiv("modal-button-container");
		buttons.createEl("button", { text: "Cancel" }).onclick = () => this.close();
		const apply = buttons.createEl("button", { cls: "mod-cta" });
		const update = () => {
			folder.settingEl.toggle(!storage.pdfBesideNote);
			const destination = pdfFolderFor(storage, "");
			const current = destination && this.app.vault.getAbstractFileByPath(destination);
			const invalid = !storage.pdfBesideNote && (
				!storage.pdfFolder || /(^|[\\/])\.|[<>:"|?*]/.test(storage.pdfFolder) ||
				(current && !(current instanceof TFolder))
			);
			const { moves, shared } = movePlan(attachments, storage);
			apply.disabled = !!invalid;
			apply.setText(moves.length ? `Apply and move ${moves.length} PDF${moves.length === 1 ? "" : "s"}` : "Apply");
			preview.setText(invalid ? "Choose a valid vault folder." :
				"Applies to new PDFs and existing PDFs linked from paper properties. Name conflicts get a numbered suffix." +
				(shared ? ` ${shared} shared across different folders will stay in place.` : ""));
		};
		location.addDropdown((d) => d.addOption("shared", "One shared folder").addOption("note", "Beside each paper note")
			.setValue(storage.pdfBesideNote ? "note" : "shared").onChange((value) => {
				storage.pdfBesideNote = value === "note";
				update();
			}));
		folder.addText((t) => {
			folderSuggest(this.app, t.inputEl);
			t.setValue(storage.pdfFolder || "/").onChange((value) => {
				storage.pdfFolder = value.trim();
				update();
			});
		});
		update();
		apply.onclick = () => void (async () => {
			if (apply.disabled) return;
			apply.disabled = true;
			const { moves } = movePlan(attachments, storage);
			this.close();
			PdfStorageModal.moving = true;
			const previous = { pdfFolder: settings.import.pdfFolder, pdfBesideNote: settings.import.pdfBesideNote };
			Object.assign(settings.import, storage);
			try {
				await this.plugin.saveSettings();
			} catch (error) {
				PdfStorageModal.moving = false;
				Object.assign(settings.import, previous);
				new Notice("Could not save PDF storage settings. No files moved.");
				console.error(error);
				return;
			}
			let failed = 0;
			const progress = moves.length > 1 ? new Notice("Moving PDFs…", 0) : null;
			for (const [i, { attachment, folder }] of moves.entries()) {
				progress?.setMessage(`Moving PDFs… ${i + 1}/${moves.length}`);
				try {
					await moveAttachment(this.app, settings, attachment, folder);
				} catch (error) {
					failed++;
					console.error("Paper Manager++: PDF move failed", attachment.pdf.path, error);
				}
			}
			progress?.hide();
			PdfStorageModal.moving = false;
			this.refresh();
			if (moves.length) new Notice(`Moved ${moves.length - failed} of ${moves.length} PDFs.` + (failed ? " Check the console for failures." : ""));
		})();
	}
}
