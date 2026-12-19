/**
 * BibTeX feature glue: commands, and (if enabled in the settings) keeping one .bib file per
 * collection up to date whenever paper notes change, move or disappear.
 */
import { Notice, TFile, debounce } from "obsidian";
import { isPaper } from "../../core/paper";
import type PaperManagerPlugin from "../../main";
import { copyBibtex, writeCollectionBibFiles } from "./library";

export function registerBibtex(plugin: PaperManagerPlugin): void {
	const { app } = plugin;

	plugin.addCommand({
		id: "copy-bibtex",
		name: "Copy BibTeX of the current paper",
		checkCallback: (checking) => {
			const file = app.workspace.getActiveFile();
			if (!file || !isPaper(app, file, plugin.settings)) return false;
			if (!checking) void copyBibtex(app, plugin.settings, [file]);
			return true;
		},
	});
	plugin.addCommand({
		id: "write-bib-files",
		name: "Write a BibTeX file for each collection",
		callback: async () => {
			const written = await writeCollectionBibFiles(app, plugin.settings).catch((e) => {
				new Notice(String(e));
				return null;
			});
			if (!written) return;
			new Notice(
				written.length === 0
					? "BibTeX files are already up to date (one .bib file inside each collection folder)."
					: `Wrote ${written.length} BibTeX file${written.length === 1 ? "" : "s"}:\n${written.join("\n")}`,
				8000,
			);
		},
	});

	const sync = debounce(
		() => {
			if (!plugin.settings.bibtex.autoExport) return;
			writeCollectionBibFiles(app, plugin.settings).catch((e) => new Notice(String(e)));
		},
		3000,
		true,
	);
	const onChange = (file: unknown) => {
		if (plugin.settings.bibtex.autoExport && file instanceof TFile && file.extension === "md") sync();
	};
	plugin.registerEvent(app.metadataCache.on("changed", onChange));
	plugin.registerEvent(app.vault.on("rename", onChange));
	plugin.registerEvent(app.vault.on("delete", onChange));
	plugin.registerEvent(plugin.events.on("settings-changed", sync));
}
