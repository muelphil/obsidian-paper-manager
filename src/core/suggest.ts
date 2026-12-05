/** Input suggestions for settings and modals (folders, icons, arbitrary string lists). */
import { AbstractInputSuggest, App, getIconIds, setIcon } from "obsidian";

export class StringSuggest extends AbstractInputSuggest<string> {
	constructor(
		app: App,
		private inputEl: HTMLInputElement,
		private getItems: () => string[],
		private onPick?: (value: string) => void,
		private renderIcon = false,
	) {
		super(app, inputEl);
		this.limit = 50;
	}

	protected getSuggestions(query: string): string[] {
		const q = query.trim().toLowerCase();
		const items = this.getItems();
		if (!q) return items;
		// Prefix matches first, then matches anywhere.
		const starts = items.filter((i) => i.toLowerCase().startsWith(q));
		const contains = items.filter((i) => !i.toLowerCase().startsWith(q) && i.toLowerCase().includes(q));
		return [...starts, ...contains];
	}

	renderSuggestion(value: string, el: HTMLElement): void {
		if (this.renderIcon) {
			el.addClass("pm-suggest-icon-row");
			setIcon(el.createSpan("pm-suggest-icon"), value);
		}
		el.createSpan({ text: value });
	}

	selectSuggestion(value: string): void {
		this.setValue(value);
		this.inputEl.dispatchEvent(new Event("input"));
		this.close();
		this.onPick?.(value);
	}
}

export function folderSuggest(app: App, inputEl: HTMLInputElement, onPick?: (value: string) => void) {
	return new StringSuggest(
		app,
		inputEl,
		() =>
			app.vault
				.getAllFolders(false)
				.map((f) => f.path)
				.sort((a, b) => a.localeCompare(b)),
		onPick,
	);
}

export function iconSuggest(app: App, inputEl: HTMLInputElement) {
	return new StringSuggest(
		app,
		inputEl,
		() => getIconIds().map((id) => id.replace(/^lucide-/, "")),
		undefined,
		true,
	);
}
