/**
 * Attaching a PDF to an existing paper note (drag and drop onto the table, or other features):
 * the PDF is stored in the configured destination under the note's name (the import file
 * name convention), and the note's pdf property is set.
 */
import { editFrontmatter } from "./frontmatter";
import { App, Modal, Notice, Setting, TFile, getFrontMatterInfo, parseYaml } from "obsidian";
import { freePdfPath, pdfFolderFor } from "./pdf-storage";
import { parseWikilink, readProp, writeKey } from "./paper";
import type { PaperManagerSettings } from "./settings";

function isPdf(data: ArrayBuffer): boolean {
	return new TextDecoder().decode(new Uint8Array(data.slice(0, 5))).startsWith("%PDF");
}

type Choice = "cancel" | "replace" | "both";
const pending = new WeakSet<TFile>();

function confirmReplacement(app: App, note: TFile, previous: string, next: string): Promise<Choice> {
	return new Promise((resolve) => {
		const modal = new Modal(app);
		modal.setTitle("Change the PDF for " + note.basename + "?");
		modal.contentEl.createEl("p", { text: "Current PDF: " + previous });
		modal.contentEl.createEl("p", { text: "New PDF: " + next });
		modal.contentEl.createEl("p", { text: "The current file stays in the vault. Keep both also saves its link in the additionalPDFs property." });
		const choose = (choice: Choice) => {
			resolve(choice);
			modal.close();
		};
		new Setting(modal.contentEl)
			.addButton((b) => b.setButtonText("Cancel").onClick(() => choose("cancel")))
			.addButton((b) => b.setButtonText("Keep both").onClick(() => choose("both")))
			.addButton((b) => b.setButtonText("Replace link").onClick(() => choose("replace")));
		modal.onClose = () => resolve("cancel");
		modal.open();
	});
}

/** source: a dropped file from outside Obsidian, or a PDF that is already in the vault (moved and renamed). */
export async function attachPdf(app: App, settings: PaperManagerSettings, note: TFile, source: File | TFile): Promise<boolean> {
	if (pending.has(note)) return false;
	pending.add(note);
	const folder = pdfFolderFor(settings.import, note.parent?.path ?? "");
	let path: string;
	try {
		// Read the current property from disk even if the previous attachment is still being indexed.
		const spec = settings.properties.pdf;
		const info = getFrontMatterInfo(await app.vault.read(note));
		const fm = (info.exists ? parseYaml(info.frontmatter) : {}) as Record<string, unknown>;
		const raw = readProp(fm, spec);
		if (raw != null && typeof raw !== "string") throw new Error("Check the PDF property. Expected a single link.");
		const link = raw ? parseWikilink(raw).path : "";
		const current = link ? app.metadataCache.getFirstLinkpathDest(link, note.path) ?? app.vault.getFileByPath(link) : null;
		if (source === current) return true;
		const choice = current ? await confirmReplacement(app, note, current.path, source.name) : "replace";
		if (choice === "cancel") return false;
		if (folder && !app.vault.getAbstractFileByPath(folder)) await app.vault.createFolder(folder);
		if (source instanceof TFile) {
			if (source.extension !== "pdf") throw new Error(`${source.name} is not a PDF`);
			path = source.basename === note.basename && source.parent?.path === (folder || "/") ? source.path : freePdfPath(app, folder, note.basename);
			if (path !== source.path) await app.fileManager.renameFile(source, path);
		} else {
			const data = await source.arrayBuffer();
			if (!isPdf(data)) throw new Error(`${source.name} is not a PDF`);
			path = freePdfPath(app, folder, note.basename);
			await app.vault.createBinary(path, data);
		}
		await editFrontmatter(app, note, (fm: Record<string, unknown>) => {
			if (readProp(fm, spec) !== raw) throw new Error("The PDF link changed. Check the paper before trying again.");
			if (choice === "both" && current) {
				const extra = fm.additionalPDFs;
				const links: unknown[] = Array.isArray(extra) ? extra : extra ? [extra] : [];
				fm.additionalPDFs = [...new Set([...links, `[[${current.path}]]`])];
			}
			fm[writeKey(fm, spec)] = `[[${path}]]`;
		});
		new Notice(`PDF attached: ${path}`);
		return true;
	} catch (e) {
		new Notice(`Could not attach the PDF: ${e instanceof Error ? e.message : String(e)}`);
		return false;
	} finally {
		pending.delete(note);
	}
}
