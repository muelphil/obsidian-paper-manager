/**
 * ONE-TIME DEVELOPMENT TOOL, not a feature. Delete after use:
 *   1. delete this file (src/dev/one-time-rename.ts),
 *   2. delete the two lines marked "ONE-TIME" in src/main.ts.
 * Nothing else depends on it (styles: the ".pm-rename-*" block at the end of styles.css, also marked).
 *
 * Renames paper notes named "Title (2505.07459v2)" / "Title (10.1145 …)" (old import default) to the
 * title alone; Obsidian's rename updates the links to them.
 */
import { type App, Modal, Notice, Setting, TFile, normalizePath, setIcon, setTooltip } from "obsidian";
import { removeByteOrderMark } from "../core/frontmatter";
import { isPaper } from "../core/paper";
import type PaperManagerPlugin from "../main";

/** A trailing " (arXiv id)", " (old-style arXiv id)" or " (DOI with / replaced)". */
const ID_SUFFIX = /\s+\((?:\d{4}\.\d{4,5}(?:v\d+)?|[a-z-]+(?:\.[A-Z]{2})?\s?\d{7}(?:v\d+)?|10\.\d{4,9}[^()]*)\)$/i;

interface Rename {
	file: TFile;
	target: string;
}

function plan(plugin: PaperManagerPlugin): { renames: Rename[]; blocked: TFile[] } {
	const { app, settings } = plugin;
	const renames: Rename[] = [];
	const blocked: TFile[] = [];
	const taken = new Set<string>();
	for (const file of app.vault.getMarkdownFiles()) {
		if (!ID_SUFFIX.test(file.basename) || !isPaper(app, file, settings)) continue;
		const name = file.basename.replace(ID_SUFFIX, "").trim();
		const target = normalizePath(`${file.parent?.path ?? ""}/${name}.md`);
		if (!name || taken.has(target.toLowerCase()) || app.vault.getAbstractFileByPath(target)) {
			blocked.push(file);
			continue;
		}
		taken.add(target.toLowerCase());
		renames.push({ file, target });
	}
	return { renames, blocked };
}

/**
 * Obsidian's link update misses some links, e.g. in the frontmatter of notes that start with a byte order
 * mark. Links that still point to an old name (now unresolved) are rewritten here. Returns the number of
 * notes changed.
 */
async function fixLeftoverLinks(app: App, renamed: Map<string, string>): Promise<number> {
	// The metadata cache needs a moment to notice the renames.
	await new Promise((r) => window.setTimeout(r, 1500));
	let changed = 0;
	for (const [source, targets] of Object.entries(app.metadataCache.unresolvedLinks)) {
		const stale = Object.keys(targets).filter((t) => renamed.has(t.split("/").pop() ?? t));
		const file = app.vault.getAbstractFileByPath(source);
		if (!stale.length || !(file instanceof TFile)) continue;
		await app.vault.process(file, (data) => {
			let out = data;
			for (const link of stale) {
				const name = link.split("/").pop() ?? link;
				const escaped = link.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
				out = out.replace(new RegExp(`\\[\\[${escaped}(?=[\\]|#^])`, "g"), `[[${link.slice(0, link.length - name.length)}${renamed.get(name)}`);
			}
			return out;
		});
		changed++;
	}
	return changed;
}

/**
 * Obsidian's link update edits at offsets that are one character off in notes starting with a byte order
 * mark (it drops a character before the link and leaves a stray "]"). The mark is removed from every note
 * linking to a renamed paper first.
 */
async function stripMarksInLinkingNotes(app: App, renames: Rename[]): Promise<void> {
	const targets = new Set(renames.map((r) => r.file.path));
	for (const [source, links] of Object.entries(app.metadataCache.resolvedLinks)) {
		if (!Object.keys(links).some((t) => targets.has(t))) continue;
		const file = app.vault.getAbstractFileByPath(source);
		if (file instanceof TFile) await removeByteOrderMark(app, file);
	}
	// Let the metadata cache re-read the changed notes before links are rewritten.
	await new Promise((r) => window.setTimeout(r, 500));
}

class RenameModal extends Modal {
	constructor(
		plugin: PaperManagerPlugin,
		private renames: Rename[],
		private blocked: TFile[],
	) {
		super(plugin.app);
	}

	onOpen(): void {
		const { contentEl, renames, blocked } = this;
		this.setTitle("Remove ids from paper note names");
		contentEl.addClass("pm-rename-modal");
		const n = renames.length;
		contentEl.createEl("p", {
			text: `${n} paper note${n === 1 ? "" : "s"} end${n === 1 ? "s" : ""} in an arXiv id or DOI. They are renamed to the title alone; links to them are updated.`,
		});
		const autoUpdate = (this.app.vault as unknown as { getConfig(k: string): unknown }).getConfig("alwaysUpdateLinks") === true;
		if (!autoUpdate) {
			const warn = contentEl.createDiv("pm-rename-warning");
			setIcon(warn.createSpan("pm-rename-warning-icon"), "alert-triangle");
			warn.createSpan({
				text: 'Turn on "Automatically update internal links" (Settings → Files and links) first, otherwise links to these notes break. Then run this command again.',
			});
		}
		const list = contentEl.createDiv("pm-rename-list");
		for (const r of renames.slice(0, 200)) {
			const row = list.createDiv("pm-rename-row");
			row.createDiv({ cls: "pm-rename-old", text: r.file.basename });
			row.createDiv({ cls: "pm-rename-new", text: `→ ${r.target.split("/").pop()?.replace(/\.md$/, "")}` });
		}
		if (renames.length > 200) list.createDiv({ cls: "pm-rename-more", text: `and ${renames.length - 200} more` });
		if (blocked.length) {
			const kept = contentEl.createEl("p", {
				cls: "pm-import-hint",
				text: `${blocked.length} note${blocked.length === 1 ? " keeps its" : "s keep their"} name: a note with the title alone already exists, probably a duplicate.`,
			});
			setTooltip(kept, blocked.map((f) => f.basename).join("\n"));
		}
		new Setting(contentEl.createDiv("pm-import-buttons"))
			.addButton((b) => b.setButtonText("Cancel").onClick(() => this.close()))
			.addButton((b) =>
				b
					.setButtonText(`Rename ${n} note${n === 1 ? "" : "s"}`)
					.setCta()
					.setDisabled(n === 0 || !autoUpdate)
					.onClick(async () => {
						b.setDisabled(true);
						let done = 0;
						const notice = new Notice(`Renaming 0 of ${n}…`, 0);
						await stripMarksInLinkingNotes(this.app, renames);
						const renamed = new Map<string, string>();
						for (const r of renames) {
							const old = r.file.basename;
							try {
								await this.app.fileManager.renameFile(r.file, r.target);
								renamed.set(old, r.file.basename);
								done++;
							} catch (e) {
								console.debug("Paper Manager++: rename failed", r.file.path, e);
							}
							notice.setMessage(`Renaming ${done} of ${n}…`);
						}
						notice.setMessage("Checking links…");
						const fixed = await fixLeftoverLinks(this.app, renamed);
						notice.hide();
						new Notice(`Renamed ${done} of ${n} paper notes.${fixed ? ` Fixed links in ${fixed} more note${fixed === 1 ? "" : "s"}.` : ""}`);
						this.close();
					}),
			);
	}
}

export function registerRename(plugin: PaperManagerPlugin): void {
	plugin.addCommand({
		id: "one-time-remove-ids-from-note-names",
		name: "(one-time) Remove ids from paper note names",
		callback: () => {
			const { renames, blocked } = plan(plugin);
			if (renames.length === 0 && blocked.length === 0) {
				new Notice("No paper note name ends in an arXiv id or DOI.");
				return;
			}
			new RenameModal(plugin, renames, blocked).open();
		},
	});
}
