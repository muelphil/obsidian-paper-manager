/** Feature 1: registers the "Papers" view type for Obsidian Bases. */
import type PaperManagerPlugin from "../../main";
import { PAPER_VIEW_TYPE, PaperTableView } from "./paper-table-view";

export function registerBaseView(plugin: PaperManagerPlugin): void {
	plugin.registerBasesView(PAPER_VIEW_TYPE, {
		name: "Papers",
		icon: "graduation-cap",
		factory: (controller, containerEl) => new PaperTableView(controller, containerEl, plugin),
		options: () => [
			{
				type: "toggle",
				key: "showTitle",
				displayName: "Title column (title + year, links to the note)",
				default: true,
			},
			{
				type: "toggle",
				key: "showShortcut",
				displayName: 'Shortcut column ("Author et al. (year)")',
				default: false,
			},
			{
				type: "toggle",
				key: "showPdf",
				displayName: "PDF column",
				default: true,
			},
		],
	});
}
