/**
 * Collections feature glue: file-explorer context menu entry to pin/unpin a folder as a collection.
 * The collection logic itself (listing, moving) lives in core/collections.ts.
 */
import { TFolder } from "obsidian";
import type PaperManagerPlugin from "../../main";

export function registerCollections(plugin: PaperManagerPlugin): void {
	plugin.registerEvent(
		plugin.app.workspace.on("file-menu", (menu, file) => {
			if (!(file instanceof TFolder) || file.isRoot()) return;
			const pinned = plugin.settings.pinnedCollections.includes(file.path);
			menu.addItem((item) =>
				item
					.setSection("action")
					.setTitle(pinned ? "Paper Manager++: remove collection folder" : "Paper Manager++: make collection folder")
					.setIcon(pinned ? "pin-off" : "library")
					.onClick(async () => {
						if (pinned) plugin.settings.pinnedCollections.remove(file.path);
						else plugin.settings.pinnedCollections.push(file.path);
						await plugin.saveSettings();
					}),
			);
		}),
	);
	// Keep pinned paths valid when folders are renamed or deleted.
	plugin.registerEvent(
		plugin.app.vault.on("rename", async (file, oldPath) => {
			if (!(file instanceof TFolder)) return;
			const pins = plugin.settings.pinnedCollections;
			let changed = false;
			pins.forEach((pin, i) => {
				if (pin === oldPath || pin.startsWith(oldPath + "/")) {
					pins[i] = file.path + pin.slice(oldPath.length);
					changed = true;
				}
			});
			if (changed) await plugin.saveSettings();
		}),
	);
	plugin.registerEvent(
		plugin.app.vault.on("delete", async (file) => {
			if (!(file instanceof TFolder)) return;
			const pins = plugin.settings.pinnedCollections;
			const kept = pins.filter((pin) => pin !== file.path && !pin.startsWith(file.path + "/"));
			if (kept.length !== pins.length) {
				plugin.settings.pinnedCollections = kept;
				await plugin.saveSettings();
			}
		}),
	);
}
