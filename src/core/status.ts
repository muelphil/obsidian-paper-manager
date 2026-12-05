/**
 * The interactive status pill used by the table and the note bar.
 * Click: next configured status (optionally passing through "no status").
 * Right-click, or click on a status that is not configured: menu with every status, so a value
 * that is not part of the cycle is never overwritten by accident and can always be set again.
 */
import { App, Menu, TFile } from "obsidian";
import { setStatus } from "./actions";
import { isPaper, readPaper } from "./paper";
import type { PaperManagerSettings } from "./settings";
import { renderStatusPill } from "./ui";

/** Statuses used by papers in the vault that are not configured in the settings. */
export function unconfiguredStatuses(app: App, settings: PaperManagerSettings): string[] {
	const known = new Set(settings.statuses.map((s) => s.name));
	const found = new Set<string>();
	for (const file of app.vault.getMarkdownFiles()) {
		if (!isPaper(app, file, settings)) continue;
		const status = readPaper(app, file, settings).status;
		if (status && !known.has(status)) found.add(status);
	}
	return [...found].sort((a, b) => a.localeCompare(b));
}

export function nextStatus(settings: PaperManagerSettings, current: string): string | null {
	const names = settings.statuses.map((s) => s.name).filter(Boolean);
	if (names.length === 0) return null;
	const i = names.indexOf(current);
	if (i === names.length - 1 && settings.cycleIncludesNoStatus) return "";
	return names[(i + 1) % names.length];
}

export function showStatusMenu(
	app: App,
	settings: PaperManagerSettings,
	files: TFile[],
	current: string | null,
	evt: MouseEvent,
): void {
	const menu = new Menu();
	const add = (name: string, title: string) =>
		menu.addItem((item) =>
			item
				.setTitle(title)
				.setChecked(current === name)
				.onClick(() => {
					for (const file of files) void setStatus(app, settings, file, name);
				}),
		);
	for (const s of settings.statuses) if (s.name) add(s.name, s.name);
	const others = unconfiguredStatuses(app, settings);
	if (others.length > 0) {
		menu.addSeparator();
		for (const name of others) add(name, name);
	}
	menu.addSeparator();
	add("", "No status");
	menu.showAtMouseEvent(evt);
}

export function renderStatusControl(
	parent: HTMLElement,
	app: App,
	settings: PaperManagerSettings,
	file: TFile,
	status: string,
): HTMLElement {
	const configured = settings.statuses.some((s) => s.name === status);
	const pill = renderStatusPill(
		parent,
		status,
		settings,
		(evt) => {
			if (status && !configured) {
				showStatusMenu(app, settings, [file], status, evt);
				return;
			}
			const next = nextStatus(settings, status);
			if (next !== null) void setStatus(app, settings, file, next);
		},
		status && !configured
			? "Click to choose a status"
			: "Click: next status. Right-click: choose a status",
	);
	pill.addEventListener("contextmenu", (evt) => {
		evt.preventDefault();
		evt.stopPropagation();
		showStatusMenu(app, settings, [file], status, evt);
	});
	return pill;
}
