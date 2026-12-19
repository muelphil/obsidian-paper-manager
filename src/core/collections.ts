/**
 * Collections: a collection is a folder that holds paper notes.
 * Listed are all folders that directly contain at least one paper, plus the folders pinned in settings
 * (pinned folders stay listed when empty; unpinned ones vanish once their last paper is gone).
 */
import {
	App,
	FuzzySuggestModal,
	Menu,
	Modal,
	Notice,
	Setting,
	TFile,
	TFolder,
	normalizePath,
	setIcon,
} from "obsidian";
import type PaperManagerPlugin from "../main";
import { moveAttachment, paperAttachments } from "./pdf-storage";
import { isPaper } from "./paper";
import type { PaperManagerSettings } from "./settings";
import { folderSuggest } from "./suggest";

/**
 * The collection a note belongs to: its folder, or, when that folder is named like the paper
 * subfolder setting (e.g. "Papers"), the folder above it ("/" for the vault root).
 */
export function collectionOf(file: TFile, settings: PaperManagerSettings): string {
	const parent = file.parent;
	if (!parent) return "/";
	if (!parent.isRoot() && isPaperSubfolderName(parent.name, settings)) return parent.parent?.path ?? "/";
	return parent.path;
}

/** The folder where papers of a collection are stored (the collection or its paper subfolder). */
export function paperFolderOf(app: App, collection: string, settings: PaperManagerSettings): string {
	const sub = settings.paperSubfolders.map((s) => s.trim()).find(Boolean);
	if (!sub) return collection;
	const base = collection === "/" || collection === "" ? "" : collection;
	// Already a paper subfolder (e.g. picked via "Other folder…"): use it as is.
	if (base && isPaperSubfolderName(base.split("/").pop() ?? "", settings)) return base;
	const folder = app.vault.getAbstractFileByPath(base || "/");
	// An existing paper subfolder of the collection wins (any of the configured names, any spelling).
	const existing = folder instanceof TFolder ? folder.children.find((c) => c instanceof TFolder && isPaperSubfolderName(c.name, settings)) : undefined;
	return normalizePath(`${base}/${existing?.name ?? sub}`);
}

export function isPaperSubfolderName(name: string, settings: PaperManagerSettings): boolean {
	const lower = name.toLowerCase();
	return settings.paperSubfolders.some((s) => s.trim() && s.trim().toLowerCase() === lower);
}

export function listCollections(app: App, settings: PaperManagerSettings): string[] {
	const folders = new Set<string>();
	for (const file of app.vault.getMarkdownFiles()) {
		if (!file.parent || !isPaper(app, file, settings)) continue;
		const collection = collectionOf(file, settings);
		// Papers directly at the vault root are unfiled; with a paper subfolder at the root, the root is a collection.
		if (collection === "/" && file.parent.isRoot()) continue;
		folders.add(collection);
	}
	for (const pinned of settings.pinnedCollections) {
		if (!pinned || pinned === "/") continue;
		if (app.vault.getAbstractFileByPath(pinned) instanceof TFolder) folders.add(pinned);
	}
	return [...folders].sort((a, b) => a.localeCompare(b));
}

export function collectionName(path: string, choices: string[] = []): string {
	if (path === "/" || path === "") return "Vault (top level)";
	const parts = path.split("/");
	for (let n = 1; n < parts.length; n++) {
		const label = parts.slice(-n).join("/");
		if (!choices.some((other) => other !== path && (other === label || other.endsWith("/" + label)))) return label;
	}
	return path;
}

/** True if the file lives in the collection folder or one of its subfolders. */
export function inCollection(file: TFile, collection: string, settings: PaperManagerSettings): boolean {
	if (!collection) return true;
	const parent = file.parent?.path ?? "/";
	if (collection === "/") return collectionOf(file, settings) === "/";
	return parent === collection || parent.startsWith(collection + "/");
}

/** Moves papers into a collection (into its paper subfolder if that setting is used). */
export async function moveToCollection(app: App, files: TFile[], collection: string, settings: PaperManagerSettings): Promise<void> {
	const attachments = settings.import.pdfBesideNote ? paperAttachments(app, settings) : [];
	const movedFiles = new Set<TFile>();
	const failed: string[] = [];
	const folder = paperFolderOf(app, collection, settings);
	if (folder !== "/" && !app.vault.getAbstractFileByPath(folder)) await app.vault.createFolder(folder).catch(() => undefined);
	for (const file of files) {
		if ((file.parent?.path ?? "/") === folder) continue;
		const target = normalizePath(`${folder === "/" ? "" : folder}/${file.name}`);
		if (app.vault.getAbstractFileByPath(target)) {
			failed.push(file.basename);
			continue;
		}
		try {
			// renameFile (not vault.rename) so that links to the note are updated.
			await app.fileManager.renameFile(file, target);
			movedFiles.add(file);
		} catch (e) {
			console.error("Paper Manager++: move failed", e);
			failed.push(file.basename);
		}
	}
	for (const attachment of attachments) {
		const owners = [...attachment.notes.keys()];
		if (!owners.some((note) => movedFiles.has(note)) || owners.some((note) => note.parent?.path !== folder)) continue;
		if (attachment.pdf.parent?.path === folder) continue;
		try {
			await moveAttachment(app, settings, attachment, folder === "/" ? "" : folder);
		} catch (error) {
			new Notice(`Could not move PDF: ${attachment.pdf.name}`);
			console.error("Paper Manager++: PDF move failed", error);
		}
	}
	const moved = movedFiles.size;
	if (moved > 0) {
		new Notice(`Moved ${moved} paper${moved === 1 ? "" : "s"} to "${collectionName(collection)}".`);
	}
	if (failed.length > 0) {
		new Notice(`Could not move ${failed.length} paper(s), e.g. "${failed[0]}" (name already exists there?).`);
	}
}

class FolderPickerModal extends FuzzySuggestModal<TFolder> {
	constructor(
		app: App,
		private onPick: (folder: TFolder) => void,
	) {
		super(app);
		this.setPlaceholder("Move to folder…");
	}
	getItems(): TFolder[] {
		return this.app.vault.getAllFolders(true);
	}
	getItemText(folder: TFolder): string {
		return folder.path;
	}
	onChooseItem(folder: TFolder): void {
		this.onPick(folder);
	}
}

/** Popup menu listing all collections plus "Other folder…"; calls onPick with the folder path. */
export function showCollectionMenu(
	app: App,
	settings: PaperManagerSettings,
	position: MouseEvent | { x: number; y: number },
	onPick: (folder: string) => void,
	current?: string,
): void {
	const menu = new Menu();
	const paths = listCollections(app, settings);
	for (const path of paths) {
		menu.addItem((item) =>
			item
				.setTitle(collectionName(path, paths))
				.setIcon("folder")
				.setChecked(path === current)
				.onClick(() => onPick(path)),
		);
	}
	menu.addSeparator();
	menu.addItem((item) =>
		item
			.setTitle("Other folder…")
			.setIcon("folder-search")
			.onClick(() => new FolderPickerModal(app, (f) => onPick(f.path)).open()),
	);
	if (position instanceof MouseEvent) menu.showAtMouseEvent(position);
	else menu.showAtPosition(position);
}

class FolderPromptModal extends Modal {
	private value = "";
	constructor(
		app: App,
		private heading: string,
		private onSubmit: (path: string) => void | Promise<void>,
	) {
		super(app);
	}
	onOpen(): void {
		this.setTitle(this.heading);
		const submit = async () => {
			const path = normalizePath(this.value.trim());
			if (!path || path === "/") return;
			try {
				if (!(this.app.vault.getAbstractFileByPath(path) instanceof TFolder)) {
					await this.app.vault.createFolder(path);
				}
			} catch (e) {
				new Notice(`Could not create folder "${path}".`);
				console.error("Paper Manager++: create folder failed", e);
				return;
			}
			this.close();
			await this.onSubmit(path);
		};
		new Setting(this.contentEl)
			.setName("Folder")
			.setDesc("Pick an existing folder or type a new path; a missing folder is created.")
			.addText((text) => {
				text.setPlaceholder("Folder path…").onChange((v) => (this.value = v));
				folderSuggest(this.app, text.inputEl);
				text.inputEl.addEventListener("keydown", (evt) => {
					if (evt.key === "Enter" && !evt.isComposing) void submit();
				});
				window.setTimeout(() => text.inputEl.focus(), 0);
			});
		new Setting(this.contentEl).addButton((b) => b.setButtonText("Add").setCta().onClick(submit));
	}
	onClose(): void {
		this.contentEl.empty();
	}
}

/** Asks for a folder (existing or new, created on demand) and passes its path on. */
export function openFolderPrompt(
	app: App,
	heading: string,
	onSubmit: (path: string) => void | Promise<void>,
): void {
	new FolderPromptModal(app, heading, onSubmit).open();
}
/** Drag-and-drop payload type for paper paths (table titles, Papers panel). Value: JSON list of paths. */
export const PAPER_DRAG_TYPE = "application/x-paper-manager-paths";

/** The Base can show all collections and accepts drops. Imports need a concrete destination. */
export function renderCollectionChooser(
	el: HTMLElement,
	plugin: PaperManagerPlugin,
	selected: string,
	select: (path: string) => void,
	base?: {
		onFolder(button: HTMLButtonElement, path: string): void;
		onDropdown(button: HTMLButtonElement): void;
	},
): void {
	el.empty();
	const paths = listCollections(plugin.app, plugin.settings);
	if (selected && !paths.includes(selected)) paths.push(selected);
	const add = () => openFolderPrompt(plugin.app, "Add collection folder", async (path) => {
		const pinned = plugin.settings.pinnedCollections;
		if (!pinned.includes(path)) pinned.push(path);
		await plugin.saveSettings();
		select(path);
	});
	const button = (path: string, label: string) => {
		const btn = el.createEl("button", { cls: "pm-collection" });
		if (selected === path && (path || base)) btn.addClass("is-active");
		setIcon(btn.createSpan(), path ? "folder" : "library");
		btn.createSpan({ text: label });
		if (path) btn.setAttr("aria-label", path);
		return btn;
	};
	const choices = base ? ["", ...paths] : paths;
	if (paths.length > 5) {
		const btn = button(selected, selected ? collectionName(selected, paths) : base ? "All collections" : "Choose collection");
		btn.addClass("pm-collection-dropdown");
		setIcon(btn.createSpan(), "chevron-down");
		btn.addEventListener("click", (evt) => {
			const menu = new Menu();
			for (const path of choices) {
				menu.addItem((item) => item
					.setTitle(path ? collectionName(path, paths) : "All collections")
					.setIcon(path ? "folder" : "library")
					.setChecked(selected === path)
					.onClick(() => select(path)));
				if (!path) menu.addSeparator();
			}
			menu.addSeparator();
			menu.addItem((item) => item.setTitle("Add collection folder…").setIcon("plus").onClick(add));
			menu.showAtMouseEvent(evt);
		});
		base?.onDropdown(btn);
	} else {
		for (const path of choices) {
			const btn = button(path, path ? collectionName(path, paths) : "All");
			btn.addEventListener("click", () => select(path));
			if (path) base?.onFolder(btn, path);
		}
	}
	const plus = el.createEl("button", { cls: "pm-collection pm-collection-add" });
	setIcon(plus.createSpan(), "plus");
	plus.setAttr("aria-label", "Add a collection folder");
	plus.addEventListener("click", add);
}
