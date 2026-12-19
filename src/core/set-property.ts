/**
 * "Set a property": writes the same value into a property of many papers at once (no LLM),
 * e.g. recommendedBy = "Anna" for a selection. List properties get the value added; other
 * properties are replaced. Removing a scalar property requires an explicit action.
 */
import { editFrontmatter } from "./frontmatter";
import { AbstractInputSuggest, App, Modal, Notice, Setting, TFile } from "obsidian";

/** Property names known to the vault, most used first. */
function knownProperties(app: App): string[] {
	const counts = new Map<string, number>();
	for (const file of app.vault.getMarkdownFiles()) {
		for (const key of Object.keys(app.metadataCache.getFileCache(file)?.frontmatter ?? {})) {
			if (key !== "position") counts.set(key, (counts.get(key) ?? 0) + 1);
		}
	}
	return [...counts].sort((a, b) => b[1] - a[1]).map(([k]) => k);
}

/** Values already used for a property, for suggestions. */
function knownValues(app: App, property: string): string[] {
	const seen = new Set<string>();
	for (const file of app.vault.getMarkdownFiles()) {
		const value: unknown = app.metadataCache.getFileCache(file)?.frontmatter?.[property];
		for (const v of Array.isArray(value) ? value : [value]) {
			if (typeof v === "string" || typeof v === "number") seen.add(String(v));
		}
	}
	return [...seen].sort((a, b) => a.localeCompare(b));
}

class ListSuggest extends AbstractInputSuggest<string> {
	constructor(
		app: App,
		private input: HTMLInputElement,
		private items: () => string[],
	) {
		super(app, input);
	}
	getSuggestions(query: string): string[] {
		const q = query.toLowerCase();
		return this.items().filter((i) => i.toLowerCase().includes(q)).slice(0, 50);
	}
	renderSuggestion(value: string, el: HTMLElement): void {
		el.setText(value);
	}
	selectSuggestion(value: string): void {
		this.input.value = value;
		this.input.dispatchEvent(new Event("input"));
		this.close();
	}
}

/** True if the property holds a list in these papers (or the vault declares it as a list type). */
function isListProperty(app: App, files: TFile[], property: string): boolean {
	const type = (app as unknown as { metadataTypeManager?: { getAssignedType?: (p: string) => string | null } }).metadataTypeManager?.getAssignedType?.(property);
	if (type === "multitext" || type === "tags" || type === "aliases") return true;
	return files.some((f) => Array.isArray(app.metadataCache.getFileCache(f)?.frontmatter?.[property]));
}

export class SetPropertyModal extends Modal {
	private property = "";
	private value = "";

	constructor(
		app: App,
		private files: TFile[],
	) {
		super(app);
	}

	onOpen(): void {
		const n = this.files.length;
		this.setTitle(`Set a property for ${n} paper${n === 1 ? "" : "s"}`);
		const hint = this.contentEl.createDiv({ cls: "setting-item-description" });

		new Setting(this.contentEl).setName("Property").addText((t) => {
			t.setPlaceholder("e.g. recommendedBy");
			new ListSuggest(this.app, t.inputEl, () => knownProperties(this.app));
			t.onChange((v) => {
				this.property = v.trim();
				updateHint();
			});
			window.setTimeout(() => t.inputEl.focus(), 0);
		});
		new Setting(this.contentEl).setName("Value").addText((t) => {
			t.setPlaceholder("e.g. Anna");
			new ListSuggest(this.app, t.inputEl, () => (this.property ? knownValues(this.app, this.property) : []));
			t.onChange((v) => {
				this.value = v;
				updateHint();
			});
			t.inputEl.addEventListener("keydown", (evt) => {
				if (evt.key === "Enter" && !evt.isComposing) void this.apply();
			});
		});
		const actions = new Setting(this.contentEl);
		const remove = actions.controlEl.createEl("button");
		const set = actions.controlEl.createEl("button", { text: "Set", cls: "mod-cta" });
		remove.addEventListener("click", () => void this.apply(true));
		set.addEventListener("click", () => void this.apply());
		const updateHint = () => {
			const key = this.property;
			const value = this.value.trim();
			const list = !!key && isListProperty(this.app, this.files, key);
			const values = this.files.map((file) => this.app.metadataCache.getFileCache(file)?.frontmatter?.[key] as unknown);
			const existing = values.filter((v) => v !== undefined);
			const replaced = existing.filter((v) => v !== value).length;
			set.disabled = !key || !value;
			remove.toggle(!list && !!key && !value && !!existing.length);
			remove.setText(`Remove property from ${existing.length} paper${existing.length === 1 ? "" : "s"}`);
			hint.setText(!key ? "Choose a property."
				: list ? "Enter a value to add to the list. Existing entries are kept."
				: !value ? `${existing.length} of ${n} papers have this property. Enter a value to set it.`
				: `Replaces ${replaced} existing values and adds the property to ${n - existing.length} papers.`);
		};
		updateHint();
	}

	private async apply(remove = false): Promise<void> {
		const property = this.property;
		if (!property) {
			new Notice("Enter a property name.");
			return;
		}
		const value = this.value.trim();
		const list = isListProperty(this.app, this.files, property);
		if (remove ? list || !!value : !value) return;
		this.close();
		let changed = 0;
		for (const file of this.files) {
			await editFrontmatter(this.app, file, (fm: Record<string, unknown>) => {
				if (list) {
					const current = fm[property];
					const items: unknown[] = Array.isArray(current) ? current : current == null || current === "" ? [] : [current];
					if (items.some((i) => String(i) === value)) return;
					fm[property] = [...items, value];
				} else if (remove) {
					if (!(property in fm)) return;
					delete fm[property];
				} else {
					if (fm[property] === value) return;
					fm[property] = value;
				}
				changed++;
			});
		}
		new Notice(`${remove ? "Removed" : "Set"} "${property}" in ${changed} of ${this.files.length} paper${this.files.length === 1 ? "" : "s"}.`);
	}
}
