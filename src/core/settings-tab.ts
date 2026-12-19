/** Settings UI. The data model and defaults live in settings.ts. */
import { App, Notice, PluginSettingTab, SecretComponent, Setting, type SettingDefinitionItem, TFile, TFolder, normalizePath, setIcon } from "obsidian";
import { createPromptFile } from "../features/summarizer/prompt-file";
import { PdfStorageModal } from "./pdf-storage";
import { addPanels } from "../features/panels";
import type PaperManagerPlugin from "../main";
import { listModels, modelChoices } from "./llm";
import { addModelTest } from "./model-test";
import { unconfiguredStatuses } from "./status";
import { StringSuggest, folderSuggest, iconSuggest } from "./suggest";
import { DEFAULT_SETTINGS, REASONING_EFFORTS, emptyFilter, type OpenMode, type PropertyMap, type ReasoningEffort } from "./settings";

const PROPERTY_LABELS: Record<keyof PropertyMap, [string, string]> = {
	title: ["Title", "Falls back to the file name."],
	authors: ["Authors", "List of names; wikilinks are fine."],
	date: ["Publication date", "A date or a year."],
	pdf: ["PDF", "Internal link to the PDF file."],
	status: ["Status", ""],
	rating: ["Rating", "Number from 0 to 5."],
	tags: ["Tags", ""],
	paperId: ["Paper ID", "arXiv ID or DOI, used in references."],
	url: ["URL", ""],
};

function list(value: string): string[] {
	return value
		.split(",")
		.map((v) => v.trim())
		.filter(Boolean);
}

// Search indexes the six sections without creating any controls or reading the vault.
const TABS: [string, string, string[]][] = [
	["general", "General", ["paper tag", "open papers", "hidden tags", "tag colors", "date format", "action bar", "properties", "metadata", "callout"]],
	["table", "Table & collections", ["paper subfolders", "ignored folders", "sidebar panels", "statuses", "saved views"]],
	["import", "Import & BibTeX", ["folder for new notes", "download PDFs", "PDF storage", "institutional access proxy", "note template", "file name", "API keys", "OpenAlex", "Semantic Scholar", "Crossref", "citekey pattern"]],
	["ai", "AI models", ["LLM endpoints", "summarizer", "instructions", "temperature", "semantic search", "embedding model", "reranker", "index"]],
	["notes", "Notes, links & export", ["checklists", "checkboxes", "paper search", "citation trigger", "export templates"]],
	["integrations", "PDF & MCP", ["citation popover", "MCP server", "port", "access token", "client configuration"]],
];

export class PaperManagerSettingTab extends PluginSettingTab {
	constructor(
		app: App,
		private plugin: PaperManagerPlugin,
	) {
		super(app, plugin);
	}

	/** Tab shown when the settings are (re)rendered. */
	activeTab = "general";

	getSettingDefinitions(): SettingDefinitionItem[] {
		return [
			{
				type: "group",
				cls: "pm-settings-tabs",
				items: TABS.map(([id, name, aliases]) => ({
					name, aliases,
					render: (setting: Setting) => {
						const row = setting.settingEl;
						row.empty();
						this.tabButton(row, id, name);
						// Obsidian focuses the matching setting after a global search.
						row.addEventListener("focus", () => {
							this.activate(id);
							const search = row.ownerDocument.querySelector<HTMLInputElement>(".mod-settings input[type=search]");
							const query = search?.value.trim().toLowerCase();
							if (query) window.setTimeout(() => this.highlightSetting(id, query), 0);
						});
					},
				})),
			},
			{
				name: "Paper Manager++",
				searchable: false,
				render: (setting) => {
					setting.settingEl.addClass("pm-settings-body");
					this.renderPanes(setting.settingEl);
				},
			},
		];
	}

	/** Fallback for Obsidian 1.11 and 1.12. Both layouts share the same controls. */
	display(): void {
		this.containerEl.empty();
		const bar = this.containerEl.createDiv("pm-settings-tabs");
		for (const [id, label] of TABS) this.tabButton(bar, id, label);
		this.renderPanes(this.containerEl.createDiv("pm-settings-body"));
	}

	private tabButton(parent: HTMLElement, id: string, label: string): void {
		const button = parent.createEl("button", { cls: "pm-settings-tab", text: label });
		button.dataset.tab = id;
		button.addEventListener("click", () => this.activate(id));
	}

	private activate(id: string): void {
		if (id !== this.activeTab) this.containerEl.scrollTop = 0;
		this.activeTab = id;
		this.containerEl.querySelectorAll<HTMLElement>(".pm-settings-tab").forEach((button) => {
			button.toggleClass("is-active", button.dataset.tab === id);
			button.setAttr("aria-pressed", String(button.dataset.tab === id));
		});
		this.containerEl.querySelectorAll<HTMLElement>(".pm-settings-pane").forEach((pane) => pane.toggle(pane.dataset.tab === id));
	}

	private highlightSetting(id: string, query: string): void {
		if (id !== this.activeTab) return;
		const pane = this.containerEl.querySelector<HTMLElement>(`.pm-settings-pane[data-tab="${id}"]`);
		if (!pane) return;
		const rows = Array.from(pane.querySelectorAll<HTMLElement>(".setting-item"));
		const name = (row: HTMLElement) => row.querySelector(".setting-item-name")?.textContent?.toLowerCase() ?? "";
		const words = query.replace("paper manager++", "").trim().split(/\s+/);
		const match = rows.find((row) => name(row) === query)
			?? rows.find((row) => words.every((word) => name(row).includes(word)))
			?? rows.find((row) => words.every((word) => row.textContent?.toLowerCase().includes(word)));
		if (!match) return;
		this.containerEl.querySelectorAll(".pm-setting-match").forEach((el) => el.removeClass("pm-setting-match"));
		match.addClass("pm-setting-match");
		match.scrollIntoView({ block: "center" });
		window.setTimeout(() => match.removeClass("pm-setting-match"), 3500);
	}

	private refresh(): void {
		const root = this.containerEl.querySelector<HTMLElement>(".pm-settings-body");
		if (root) this.renderPanes(root);
	}

	private renderPanes(root: HTMLElement): void {
		const settings = this.plugin.settings;
		const save = () => this.plugin.saveSettings();
		const scroll = this.containerEl.scrollTop;
		root.empty();
		const panes: Record<string, HTMLElement> = {};
		for (const [id] of TABS) {
			const pane = root.createDiv("pm-settings-pane");
			pane.dataset.tab = id;
			panes[id] = pane;
		}
		this.activate(this.activeTab);
		let containerEl = panes.general;

		new Setting(containerEl)
			.setName("Paper tag")
			.setDesc("Notes with this tag are treated as papers (they get the note bar and count as collection members).")
			.addText((t) =>
				t.setValue(settings.paperTag).onChange(async (v) => {
					settings.paperTag = v.trim().replace(/^#/, "") || DEFAULT_SETTINGS.paperTag;
					await save();
				}),
			);

		new Setting(containerEl)
			.setName("Open papers")
			.setDesc("Where a paper opens when its title is clicked in the table.")
			.addDropdown((d) =>
				d
					.addOption("tab", "In the current tab")
					.addOption("split", "To the right (split)")
					.setValue(settings.openMode)
					.onChange(async (v) => {
						settings.openMode = v as OpenMode;
						await save();
					}),
			);

		new Setting(containerEl)
			.setName("Hidden tags")
			.setDesc("Comma-separated tags that are never shown as pills.")
			.addText((t) =>
				t.setValue(settings.hiddenTags.join(", ")).onChange(async (v) => {
					settings.hiddenTags = list(v).map((x) => x.replace(/^#/, ""));
					await save();
				}),
			);

		new Setting(containerEl)
			.setName("Tag colors")
			.setDesc("How tag pills are colored in the paper table.")
			.addDropdown((d) =>
				d
					.addOption("colored", "One color per tag")
					.addOption("mono", "Single color")
					.setValue(settings.tagColors)
					.onChange(async (v) => {
						settings.tagColors = v as "mono" | "colored";
						await save();
					}),
			);

		new Setting(containerEl)
			.setName("Date format in the paper table")
			.setDesc(createFragment((f) => {
				f.appendText("How date properties are shown, e.g. DD.MM.YYYY or DD.MM.YYYY HH:mm (");
				f.createEl("a", { text: "format tokens", href: "https://momentjs.com/docs/#/displaying/format/" });
				f.appendText("). Sorting always uses the actual date. Empty = Obsidian's format.");
			}))
			.addText((t) =>
				t.setPlaceholder("YYYY-MM-DD").setValue(settings.dateFormat).onChange(async (v) => {
					settings.dateFormat = v.trim();
					await save();
				}),
			);

		new Setting(containerEl)
			.setName("Show the action bar in paper notes")
			.setDesc("Status, rating and buttons (PDF, reference, BibTeX, move, summarize, …) below the properties.")
			.addToggle((t) =>
				t.setValue(settings.noteBar).onChange(async (v) => {
					settings.noteBar = v;
					await save();
				}),
			);

		new Setting(containerEl)
			.setName("Show statuses in the side panels")
			.setDesc("Status of each paper in the Paper collections and Papers-in-this-note panels.")
			.addToggle((t) =>
				t.setValue(settings.panelStatus).onChange(async (v) => {
					settings.panelStatus = v;
					await save();
				}),
			);

		new Setting(containerEl)
			.setName("Collapse properties of paper notes")
			.setDesc("When a paper note opens, its properties block is collapsed (use with the paper header).")
			.addToggle((t) =>
				t.setValue(settings.collapseProperties).onChange(async (v) => {
					settings.collapseProperties = v;
					await save();
				}),
			);

		new Setting(containerEl)
			.setName("Show paper metadata under the title")
			.setDesc("Authors; venue, year, PDF and web link; tags — under the title of paper notes, so a note reads like a paper when the properties are collapsed.")
			.addToggle((t) =>
				t.setValue(settings.paperHeader).onChange(async (v) => {
					settings.paperHeader = v;
					await save();
				}),
			);

		new Setting(containerEl)
			.setName("Keep the leading callout rendered")			.setDesc("Obsidian puts the cursor on the first line of a note when it opens, which shows a summary callout at the top as raw text. With this on, the cursor is moved below the callout when a paper opens.")
			.addToggle((t) =>
				t.setValue(settings.keepLeadingCalloutRendered).onChange(async (v) => {
					settings.keepLeadingCalloutRendered = v;
					await save();
				}),
			);

		// ---- Collections ----
		containerEl = panes.table;
		new Setting(containerEl)
			.setName("Collections")
			.setHeading()
			.setDesc("Every folder that contains paper notes is a collection automatically. Folders added here stay listed even while they are empty. Folders can also be added from the file explorer: right-click a folder.");
		for (const path of settings.pinnedCollections) {
			new Setting(containerEl).setName(path).addExtraButton((b) =>
				b.setIcon("trash").setTooltip("Remove").onClick(async () => {
					settings.pinnedCollections.remove(path);
					await save();
					this.refresh();
				}),
			);
		}
		{
			let input: HTMLInputElement;
			const add = async () => {
				const path = input.value.trim().replace(/^\/+|\/+$/g, "");
				if (!path) return;
				if (!(this.app.vault.getAbstractFileByPath(path) instanceof TFolder)) {
					new Notice(`Folder not found: ${path}`);
					return;
				}
				if (!settings.pinnedCollections.includes(path)) settings.pinnedCollections.push(path);
				await save();
				this.refresh();
			};
			new Setting(containerEl)
				.addText((t) => {
					input = t.inputEl;
					t.setPlaceholder("Folder path…");
					folderSuggest(this.app, t.inputEl, () => void add());
					t.inputEl.addEventListener("keydown", (evt) => {
						if (evt.key === "Enter") void add();
					});
				})
				.addExtraButton((b) => b.setIcon("plus").setTooltip("Add collection").onClick(add));
		}

		new Setting(containerEl)
			.setName("Paper subfolders")
			.setDesc('Folder names that hold the papers of a collection, comma-separated. A paper in "Research/Fact checking/Papers" belongs to the collection "Fact checking". Papers imported or moved into a collection go into its existing paper subfolder, or else into a new one named like the first entry. A paper subfolder at the top level of the vault is shown as "Vault (top level)". Empty = every folder is its own collection.')
			.addText((t) =>
				t.setPlaceholder("e.g. Papers, Literature").setValue(settings.paperSubfolders.join(", ")).onChange(async (v) => {
					settings.paperSubfolders = v.split(",").map((x) => x.trim().replace(/^\/+|\/+$/g, "")).filter(Boolean);
					await save();
				}),
			);

		new Setting(containerEl)
			.setName("Ignored folders")
			.setHeading()
			.setDesc("Notes in these folders and their subfolders are never treated as papers, even if they have the paper tag (e.g. a folder of LinkedIn posts about papers).");
		for (const path of settings.ignoredFolders) {
			new Setting(containerEl).setName(path).addExtraButton((b) =>
				b.setIcon("trash").setTooltip("Stop ignoring").onClick(async () => {
					settings.ignoredFolders.remove(path);
					await save();
					this.refresh();
				}),
			);
		}
		{
			let input: HTMLInputElement;
			const add = async () => {
				const path = input.value.trim().replace(/^\/+|\/+$/g, "");
				if (!path) return;
				if (!(this.app.vault.getAbstractFileByPath(path) instanceof TFolder)) {
					new Notice(`Folder not found: ${path}`);
					return;
				}
				if (!settings.ignoredFolders.includes(path)) settings.ignoredFolders.push(path);
				await save();
				this.refresh();
			};
			new Setting(containerEl)
				.addText((t) => {
					input = t.inputEl;
					t.setPlaceholder("Folder path…");
					folderSuggest(this.app, t.inputEl, () => void add());
					t.inputEl.addEventListener("keydown", (evt) => {
						if (evt.key === "Enter") void add();
					});
				})
				.addExtraButton((b) => b.setIcon("plus").setTooltip("Ignore folder").onClick(add));
		}

		new Setting(containerEl)
			.setName("Sidebar panels")
			.setHeading()
			.setDesc('"Paper collections" (left sidebar) and "Papers in this note" (right sidebar). They are added once when the plugin is first enabled; after that you can drag, close or reopen them like any sidebar tab. The library icon in the left ribbon also opens the collections panel.');
		new Setting(containerEl)
			.setName("Add the panels to the sidebars")
			.setDesc("Adds whichever of the two panels is missing and shows it.")
			.addButton((b) =>
				b.setButtonText("Add panels").onClick(async () => {
					await addPanels(this.plugin, true);
					new Notice("The paper panels are in the left and right sidebars.");
				}),
			);

		// ---- Statuses ----
		new Setting(containerEl)
			.setName("Statuses")
			.setHeading()
			.setDesc("Order = click order of the status pill. Checkbox: the task character for this status (\"- [x] [[Paper]]\"), used by the checklist sync; leave empty for none. Icon: shown in such checkboxes. Colors accept any CSS color.");
		new Setting(containerEl)
			.setName('Include "no status" in the cycle')
			.setDesc("After the last status, a click clears the status before starting over.")
			.addToggle((t) =>
				t.setValue(settings.cycleIncludesNoStatus).onChange(async (v) => {
					settings.cycleIncludesNoStatus = v;
					await save();
				}),
			);
		{
			const table = containerEl.createDiv("pm-status-editor").createEl("table", { cls: "pm-status-table" });
			const head = table.createEl("tr");
			const labels = ["", "Status", "Color", "Checkbox", "Icon", "", ""];
			for (const h of labels) head.createEl("th", { text: h });
			const feedback = table.parentElement?.createDiv({ cls: "pm-status-feedback", attr: { role: "alert" } });
			settings.statuses.forEach((status, i) => {
				const tr = table.createEl("tr");
				const preview = tr.createEl("td").createSpan({ cls: "pm-status-pill" });
				const paint = () => {
					preview.setText(status.name || "—");
					preview.toggleClass("has-color", !!status.color);
					preview.style.setProperty("--pm-status-color", status.color);
				};
				paint();
				const input = (td: HTMLTableCellElement, value: string, placeholder: string, cls: string, onChange: (v: string) => void) => {
					const el = td.createEl("input", { type: "text", cls, value, placeholder });
					td.dataset.label = labels[td.cellIndex];
					el.setAttr("aria-label", labels[td.cellIndex]);
					el.addEventListener("change", () => void (async () => {
						const name = el.value.trim();
						const char = el.value === "␣" || el.value === " " ? " " : name.slice(0, 1);
						let error = "";
						if (cls === "pm-status-name") {
							if (!name) error = "A status needs a name.";
							else if (settings.statuses.some((s) => s !== status && s.name.trim().toLowerCase() === name.toLowerCase())) error = "That status name is already in use.";
							el.value = error ? status.name : name;
						} else if (cls === "pm-status-char") {
							if (char && settings.statuses.some((s) => s !== status && s.char === char)) error = "That checkbox character is already in use.";
							const value = error ? status.char : char;
							el.value = value === " " ? "␣" : value;
						}
						feedback?.setText(error);
						if (error) return;
						onChange(el.value);
						paint();
						await save();
					})());
					return el;
				};
				input(tr.createEl("td"), status.name, "name", "pm-status-name", (v) => (status.name = v.trim()));
				const colorTd = tr.createEl("td", { cls: "pm-status-color" });
				const colorText = input(colorTd, status.color, "color", "pm-status-colortext", (v) => (status.color = v.trim()));
				const picker = colorTd.createEl("input", { type: "color" });
				// The picker only takes hex: show what a CSS variable like var(--text-faint) resolves to.
				const syncPicker = () => {
					const hex = cssColorToHex(status.color, colorTd);
					if (hex) picker.value = hex;
				};
				syncPicker();
				colorText.addEventListener("change", syncPicker);
				picker.addEventListener("input", () => void (async () => {
					status.color = picker.value;
					colorText.value = picker.value;
					paint();
					await save();
				})());
				const charEl = input(tr.createEl("td"), status.char === " " ? "␣" : status.char, "", "pm-status-char", (v) => {
					const c = v === "␣" || v === " " ? " " : v.trim().slice(0, 1);
					status.char = c;
				});
				charEl.maxLength = 1;
				charEl.title = "One character; type a space (shown as ␣) for the unchecked box [ ]";
				const iconTd = tr.createEl("td", { cls: "pm-status-icon" });
				const iconPreview = iconTd.createSpan();
				if (status.icon) setIcon(iconPreview, status.icon);
				const iconEl = input(iconTd, status.icon, "icon", "pm-status-iconname", (v) => {
					status.icon = v.trim();
					iconPreview.empty();
					if (status.icon) setIcon(iconPreview, status.icon);
				});
				iconSuggest(this.app, iconEl);
				const actions = tr.createEl("td", { cls: "pm-status-actions" });
				const move = actions.createEl("button", { cls: "clickable-icon" });
				setIcon(move, "arrow-up");
				move.title = "Move up";
				move.disabled = i === 0;
				move.addEventListener("click", () => void (async () => {
					if (i === 0) return;
					[settings.statuses[i - 1], settings.statuses[i]] = [settings.statuses[i], settings.statuses[i - 1]];
					await save();
					this.refresh();
				})());
				const del = tr.createEl("td").createEl("button", { cls: "clickable-icon" });
				setIcon(del, "trash");
				del.title = "Remove";
				del.addEventListener("click", () => void (async () => {
					settings.statuses.splice(i, 1);
					await save();
					this.refresh();
				})());
			});
		}
		const unused = unconfiguredStatuses(this.app, settings);
		const statusButtons = new Setting(containerEl).addButton((b) =>
			b.setButtonText("Add status").onClick(async () => {
				let name = "new status";
				for (let n = 2; settings.statuses.some((s) => s.name.toLowerCase() === name); n++) name = `new status ${n}`;
				settings.statuses.push({ name, color: "", char: "", icon: "" });
				await save();
				this.refresh();
			}),
		);
		if (unused.length > 0) {
			statusButtons
				.setDesc(`Used by papers in this vault but not listed: ${unused.join(", ")}`)
				.addButton((b) =>
					b.setButtonText("Add statuses found in vault").onClick(async () => {
						for (const name of unused) {
							if (name.trim() && !settings.statuses.some((s) => s.name.toLowerCase() === name.trim().toLowerCase())) settings.statuses.push({ name: name.trim(), color: "", char: "", icon: "" });
						}
						await save();
						this.refresh();
					}),
				);
		}
		// ---- Saved views ----
		new Setting(containerEl)
			.setName("Saved views")
			.setHeading()
			.setDesc('Buttons in the bar above the paper table. Use "Save view" there to store the current filter; edit name, icon and filter values here.');
		settings.savedViews.forEach((view, i) => {
			new Setting(containerEl)
				.setClass("pm-settings-view")
				.addText((t) =>
					t.setPlaceholder("Name").setValue(view.name).onChange(async (v) => {
						view.name = v;
						await save();
					}),
				)
				.addText((t) =>
				{
					iconSuggest(this.app, t.inputEl);
					t.setPlaceholder("Icon").setValue(view.icon).onChange(async (v) => {
						view.icon = v.trim();
						await save();
					});
				})
				.addText((t) =>
					t.setPlaceholder("Statuses").setValue(view.filter.statuses.join(", ")).onChange(async (v) => {
						view.filter.statuses = list(v);
						await save();
					}),
				)
				.addText((t) =>
					t.setPlaceholder("Tags").setValue(view.filter.tags.join(", ")).onChange(async (v) => {
						view.filter.tags = list(v).map((x) => x.replace(/^#/, ""));
						await save();
					}),
				)
				.addText((t) =>
				{
					folderSuggest(this.app, t.inputEl);
					t.setPlaceholder("Collection folder").setValue(view.filter.collection).onChange(async (v) => {
						view.filter.collection = v.trim();
						await save();
					});
				})
				.addExtraButton((b) =>
					b.setIcon("trash").setTooltip("Delete view").onClick(async () => {
						settings.savedViews.splice(i, 1);
						await save();
						this.refresh();
					}),
				);
		});
		new Setting(containerEl).addButton((b) =>
			b.setButtonText("Add view").onClick(async () => {
				settings.savedViews.push({ name: "New view", icon: "bookmark", filter: emptyFilter() });
				await save();
				this.refresh();
			}),
		);

		// ---- Import ----
		containerEl = panes.import;
		const imp = settings.import;
		new Setting(containerEl).setName("Import").setHeading();
		new Setting(containerEl)
			.setName("Folder for new notes")
			.setDesc("Leave empty to use the collection currently shown in the paper table.")
			.addText((t) => {
				folderSuggest(this.app, t.inputEl);
				t.setPlaceholder("Collection of the table").setValue(imp.noteFolder).onChange(async (v) => {
					imp.noteFolder = v.trim();
					await save();
				});
			});
		new Setting(containerEl)
			.setName("Download PDFs")
			.setDesc("Automatically download open-access PDFs when importing papers.")
			.addToggle((t) =>
				t.setValue(imp.downloadPdf).onChange(async (v) => {
					imp.downloadPdf = v;
					await save();
				}),
			);
		new Setting(containerEl)
			.setName("PDF storage")
			.setDesc(imp.pdfBesideNote ? "Beside each paper note" : "Shared folder · " + (imp.pdfFolder || "Vault root"))
			.addButton((b) => b.setButtonText("Change…").onClick(() => new PdfStorageModal(this.plugin, () => this.refresh()).open()));
		new Setting(containerEl)
			.setName("Institutional access proxy")
			.setDesc(
				"Optional. The proxy of your university or company library, through which subscribed publisher pages open with your institutional account. Usually a host such as kb-ku.idm.oclc.org (EZproxy); a prefix such as https://proxy.example.edu/login?url= or a pattern with {url} also works. Ask your library for the address, or leave empty.",
			)
			.addText((t) =>
				t.setPlaceholder("kb-ku.idm.oclc.org").setValue(imp.libraryProxy).onChange(async (v) => {
					imp.libraryProxy = v.trim();
					await save();
				}),
			);
		new Setting(containerEl)
			.setName("Note template")
			.setDesc("A Liquid template file for new paper notes (variables: title, authors, date, year, abstract, url, pdfLink, pdfUrl, arxivId, doi, id, venue, comments, provider, alias, citekey, bibtex, titleImage, dateImported). Leave empty for the built-in template.")
			.addText((t) => {
				new StringSuggest(this.app, t.inputEl, () => this.app.vault.getMarkdownFiles().map((f) => f.path).sort());
				t.setPlaceholder("Built-in template").setValue(imp.templatePath).onChange(async (v) => {
					imp.templatePath = v.trim();
					await save();
				});
			});
		new Setting(containerEl)
			.setName("File name")
			.setDesc("Liquid pattern for the names of new notes and PDFs. Characters that are not allowed in file names are removed.")
			.addText((t) =>
				t.setValue(imp.fileName).onChange(async (v) => {
					imp.fileName = v.trim() || DEFAULT_SETTINGS.import.fileName;
					await save();
				}),
			);

		new Setting(containerEl)
			.setName("API keys for paper lookups (all optional)")
			.setHeading()
			.setDesc(
				"Without keys, lookups use each service's anonymous budget, which is shared by everyone on your network (e.g. a whole university) and can run out. arXiv, DBLP, Europe PMC, bioRxiv and HAL need no key. Keys are kept in Obsidian's secret storage.",
			);
		new Setting(containerEl)
			.setName("OpenAlex API key")
			.setDesc("The main source for DOIs and title searches. A free key (openalex.org, account settings) gives a daily budget of your own.")
			.addComponent((el) =>
				new SecretComponent(this.app, el).setValue(imp.openAlexKeySecret).onChange(async (v) => {
					imp.openAlexKeySecret = v ?? "";
					await save();
				}),
			);
		new Setting(containerEl)
			.setName("Semantic Scholar API key")
			.setDesc("Without a key, Semantic Scholar title searches are often rate-limited. Request one at semanticscholar.org/product/api.")
			.addComponent((el) =>
				new SecretComponent(this.app, el).setValue(imp.semanticScholarKeySecret).onChange(async (v) => {
					imp.semanticScholarKeySecret = v ?? "";
					await save();
				}),
			);

		new Setting(containerEl)
			.setName("Crossref Metadata Plus token")
			.setDesc("Only if your institution subscribes to Crossref Metadata Plus. Crossref is used for DOIs and reference-list entries and works without it.")
			.addComponent((el) =>
				new SecretComponent(this.app, el).setValue(imp.crossrefTokenSecret).onChange(async (v) => {
					imp.crossrefTokenSecret = v ?? "";
					await save();
				}),
			);

		// ---- LLM endpoints ----
		containerEl = panes.ai;
		new Setting(containerEl)
			.setName("LLM endpoints")
			.setHeading()
			.setDesc("OpenAI-compatible APIs (OpenAI, OpenRouter, Ollama, vLLM, LM Studio, …). The base URL includes the version path, e.g. https://api.openai.com/v1 or http://localhost:11434/v1. API keys are kept in Obsidian's secret storage, not in the plugin's settings file.");
		settings.llm.endpoints.forEach((endpoint, i) => {
			const detect = async (notify: boolean) => {
				try {
					const found = await listModels(this.app, endpoint);
					endpoint.models = [...new Set([...found, ...endpoint.models])].sort((a, b) => a.localeCompare(b));
					await save();
					if (notify) new Notice(`${endpoint.name || "Endpoint"}: ${found.length} model${found.length === 1 ? "" : "s"} found.`);
					this.refresh();
				} catch (e) {
					if (notify) new Notice(`Could not list models: ${e instanceof Error ? e.message : String(e)}`);
				}
			};
			new Setting(containerEl)
				.setClass("pm-setting-stacked")
				.setName(`Endpoint ${i + 1}`)
				.addText((t) =>
					t.setPlaceholder("Name").setValue(endpoint.name).onChange(async (v) => {
						endpoint.name = v.trim();
						await save();
					}),
				)
				.addText((t) => {
					t.inputEl.addClass("pm-settings-wide");
					t.setPlaceholder("https://api.openai.com/v1").setValue(endpoint.baseUrl).onChange(async (v) => {
						endpoint.baseUrl = v.trim();
						await save();
					});
				})
				.addExtraButton((b) =>
					b.setIcon("trash").setTooltip("Remove endpoint").onClick(async () => {
						settings.llm.endpoints.splice(i, 1);
						await save();
						this.refresh();
					}),
				);
			new Setting(containerEl)
				.setName("API key")
				.setDesc("Choose or create a secret. Leave empty for local servers without a key.")
				.addComponent((el) =>
					new SecretComponent(this.app, el).setValue(endpoint.secret).onChange(async (v) => {
						endpoint.secret = v ?? "";
						await save();
					}),
				);
			let manual = "";
			new Setting(containerEl)
				.setClass("pm-setting-stacked")
				.setName("Models")
				.setDesc(
					endpoint.models.length === 0
						? "None yet. Detect them from the endpoint or add a model id by hand."
						: `${endpoint.models.length} model${endpoint.models.length === 1 ? "" : "s"} registered.`,
				)
				.addButton((b) => b.setButtonText("Detect models").onClick(() => void detect(true)))
				.addText((t) => t.setPlaceholder("Add model id").onChange((v) => (manual = v.trim())))
				.addExtraButton((b) =>
					b.setIcon("plus").setTooltip("Add this model id").onClick(async () => {
						if (!manual || endpoint.models.includes(manual)) return;
						endpoint.models.push(manual);
						await save();
						this.refresh();
					}),
				)
				.addExtraButton((b) =>
					b.setIcon("eraser").setTooltip("Clear the model list").onClick(async () => {
						endpoint.models = [];
						await save();
						this.refresh();
					}),
				);
		});
		new Setting(containerEl).addButton((b) =>
			b.setButtonText("Add endpoint").onClick(async () => {
				settings.llm.endpoints.push({
					id: Date.now().toString(36),
					name: "",
					baseUrl: "",
					secret: "",
					models: [],
				});
				await save();
				this.refresh();
			}),
		);

		// ---- Summarizer ----
		const sum = settings.summarizer;
		const choices = modelChoices(settings);
		const taskSetting = new Setting(containerEl)
			.setName("Model for other tasks")
			.addDropdown((d) => {
				d.addOption("", "— same as summarizer —");
				for (const [ref, label] of choices) d.addOption(ref, label);
				if (settings.llm.taskModel && !choices.some(([ref]) => ref === settings.llm.taskModel)) {
					d.addOption(settings.llm.taskModel, `${settings.llm.taskModel} (unavailable)`);
				}
				d.setValue(settings.llm.taskModel).onChange(async (v) => {
					settings.llm.taskModel = v;
					await save();
				});
			});
		taskSetting.setDesc(
			"Used to find papers in notes, suggest tags, fill properties and add or rewrite sections. Defaults to the summarizer model. Parallel requests apply to parts of a long note.",
		);
		addRunOptions(
			taskSetting,
			() => settings.llm.taskReasoning,
			(v) => (settings.llm.taskReasoning = v),
			() => settings.llm.maxParallel,
			(v) => (settings.llm.maxParallel = v),
			save,
		);
		addModelTest(this.app, taskSetting, settings, () => settings.llm.taskModel || sum.model, "chat");
		new Setting(containerEl).setName("Summarizer").setHeading();
		const summarizerSetting = new Setting(containerEl)
			.setName("Model")
			.setDesc(choices.length === 0 ? "Add an endpoint above and detect its models first." : "The model that writes paper summaries.")
			.addDropdown((d) => {
				d.addOption("", "— none —");
				for (const [ref, label] of choices) d.addOption(ref, label);
				if (sum.model && !choices.some(([ref]) => ref === sum.model)) d.addOption(sum.model, `${sum.model} (unavailable)`);
				d.setValue(sum.model).onChange(async (v) => {
					sum.model = v;
					await save();
				});
			});
		summarizerSetting.setDesc(
			choices.length === 0
				? "Add an endpoint above and detect its models first."
				: "The model that writes paper summaries, its reasoning effort, and how many papers are summarized at once. Lower the number if the endpoint answers with rate-limit or server errors.",
		);
		addRunOptions(
			summarizerSetting,
			() => sum.reasoning,
			(v) => (sum.reasoning = v),
			() => sum.maxParallel,
			(v) => (sum.maxParallel = v),
			save,
		);
		addModelTest(this.app, summarizerSetting, settings, () => sum.model, "chat");
		this.renderPromptSetting(containerEl);
		new Setting(containerEl)
			.setName("Status after summarizing")
			.setDesc("Set on a paper once its summary was written.")
			.addDropdown((d) => {
				d.addOption("", "— leave unchanged —");
				for (const s of settings.statuses) if (s.name) d.addOption(s.name, s.name);
				if (sum.statusAfter && !settings.statuses.some((s) => s.name === sum.statusAfter)) d.addOption(sum.statusAfter, sum.statusAfter);
				d.setValue(sum.statusAfter).onChange(async (v) => {
					sum.statusAfter = v;
					await save();
				});
			});
		new Setting(containerEl)
			.setName("Paper text limit")
			.setDesc("Characters of the PDF text sent to the model; longer papers are cut off. Roughly four characters per token.")
			.addText((t) =>
				t.setValue(String(sum.maxChars)).onChange(async (v) => {
					const n = Number(v);
					if (Number.isFinite(n) && n >= 1000) {
						sum.maxChars = Math.round(n);
						await save();
					}
				}),
			);
		new Setting(containerEl)
			.setName("Temperature")
			.addText((t) =>
				t.setValue(String(sum.temperature)).onChange(async (v) => {
					const n = Number(v);
					if (Number.isFinite(n) && n >= 0 && n <= 2) {
						sum.temperature = n;
						await save();
					}
				}),
			);

		// ---- Search ----
		new Setting(containerEl)
			.setName("Semantic search")
			.setHeading()
			.setDesc("An embedding model (OpenAI-compatible /embeddings) enables search by meaning in the paper table, the Papers panel and MCP. Papers are embedded from title, authors, tags, abstract and summary; the index is stored in the plugin folder (embeddings.json). Add the embedding model to an endpoint above (Detect models or add its id).");
		const modelDropdown = (name: string, desc: string, get: () => string, set: (v: string) => void, kind: "embedding" | "rerank") => {
			const setting = new Setting(containerEl)
				.setName(name)
				.setDesc(desc)
				.addDropdown((d) => {
					d.addOption("", "— off —");
					for (const [ref, label] of choices) d.addOption(ref, label);
					if (get() && !choices.some(([ref]) => ref === get())) d.addOption(get(), `${get()} (unavailable)`);
					d.setValue(get()).onChange(async (v) => {
						set(v);
						await save();
					});
				});
			addModelTest(this.app, setting, settings, get, kind);
		};
		modelDropdown("Embedding model", "", () => settings.search.embeddingModel, (v) => (settings.search.embeddingModel = v), "embedding");
		modelDropdown(
			"Reranker (optional)",
			"Re-orders the top 30 hits with a reranking model (POST /rerank, e.g. Jina, Cohere-compatible, vLLM, Infinity).",
			() => settings.search.rerankModel,
			(v) => (settings.search.rerankModel = v),
			"rerank",
		);
		new Setting(containerEl)
			.setName("Keep the index up to date")
			.setDesc(`Embed new and changed papers in the background. Papers in the index: ${this.plugin.embeddings?.size ?? 0}.`)
			.addToggle((t) =>
				t.setValue(settings.search.autoIndex).onChange(async (v) => {
					settings.search.autoIndex = v;
					await save();
				}),
			)
			.addButton((b) =>
				b.setButtonText("Build index now").onClick(async () => {
					b.setDisabled(true);
					try {
						const n = await this.plugin.embeddings.update((done, total) => {
							b.setButtonText(`${done}/${total}`);
						});
						new Notice(`Semantic index: ${n} paper${n === 1 ? "" : "s"} embedded, ${this.plugin.embeddings.size} in total.`);
					} catch (e) {
						new Notice(`Indexing failed: ${e instanceof Error ? e.message : String(e)}`);
					}
					this.refresh();
				}),
			);

		// ---- BibTeX ----
		containerEl = panes.import;
		new Setting(containerEl)
			.setName("BibTeX")
			.setHeading()
			.setDesc('There is no hidden BibTeX database. An entry is made on the fly from each paper note: its "bibtex" property if it has one (e.g. written by your import template), otherwise from its title, authors, year, venue, ids. "Copy BibTeX" (table, note bar, command) puts entries on the clipboard; .bib files are only written as described below, as regular files you can see in the file explorer (Obsidian may hide .bib files unless "Detect all file extensions" is on).');
		new Setting(containerEl)
			.setName("Citekey pattern")
			.setDesc("Generated keys for all papers, e.g. {auth}{year} → friel2024 (a, b … are appended when two papers get the same key). Tokens: {auth} {Auth} {year} {title} {Title}. A paper's own key in a \"citekey\" property is kept as it is.")
			.addText((t) =>
				t.setValue(settings.bibtex.citekeyPattern).onChange(async (v) => {
					settings.bibtex.citekeyPattern = v.trim() || "{auth}{year}";
					await save();
				}),
			);
		new Setting(containerEl)
			.setName("Keep a BibTeX file per collection")
			.setDesc('Writes "<collection>/<collection name>.bib" with all papers of the collection and updates it when papers change or move. Entries come from a note\'s "bibtex" property if present, otherwise they are generated from its properties. The files can also be written once with the command "Write a BibTeX file for each collection".')
			.addToggle((t) =>
				t.setValue(settings.bibtex.autoExport).onChange(async (v) => {
					settings.bibtex.autoExport = v;
					await save();
				}),
			);

		// ---- Checklists ----
		containerEl = panes.notes;
		const cl = settings.checklist;
		new Setting(containerEl)
			.setName("Checklists")
			.setHeading()
			.setDesc("Tasks that link to a paper note (\"- [ ] [[Paper]] …\") can drive the paper's status.");
		new Setting(containerEl)
			.setName("Tasks tied to papers")
			.setDesc("Which tasks belong to a paper: only tasks whose text starts with the paper link (\"- [ ] [[Paper]] …\"), tasks with a paper link anywhere, or none (feature off).")
			.addDropdown((d) =>
				d
					.addOption("start", "Link at the start of the task")
					.addOption("anywhere", "Link anywhere in the task")
					.addOption("off", "Off")
					.setValue(cl.mode)
					.onChange(async (v) => {
						cl.mode = v as typeof cl.mode;
						await save();
					}),
			);
		new Setting(containerEl)
			.setName("Sync checkboxes across notes")
			.setDesc("Changing such a checkbox gives every other task linking to the same paper (in any note) the same checkbox state.")
			.addToggle((t) =>
				t.setValue(cl.syncCheckboxes).onChange(async (v) => {
					cl.syncCheckboxes = v;
					await save();
				}),
			);
		new Setting(containerEl)
			.setName("Status changes update checkboxes")
			.setDesc("When a paper's status is changed elsewhere (table, note bar, MCP), its tasks get the checkbox state mapped to that status (first matching row below).")
			.addToggle((t) =>
				t.setValue(cl.statusToCheckbox).onChange(async (v) => {
					cl.statusToCheckbox = v;
					await save();
				}),
			);
		new Setting(containerEl)
			.setName("Status menu on right-click")
			.setDesc("Right-clicking such a task lists the paper statuses.")
			.addToggle((t) =>
				t.setValue(cl.contextMenu).onChange(async (v) => {
					cl.contextMenu = v;
					await save();
				}),
			);
		new Setting(containerEl)
			.setName("Status icons in checkboxes")
			.setDesc("Checkboxes with a status's character get its color and icon (e.g. [>] blue clock for deferred). Applies to all tasks with these characters.")
			.addToggle((t) =>
				t.setValue(cl.styleCheckboxes).onChange(async (v) => {
					cl.styleCheckboxes = v;
					await save();
				}),
			);
		new Setting(containerEl).setDesc("Which checkbox character stands for which status is set in the status table: Table & collections → Statuses.");
		// ---- Links ----
		const links = settings.links;
		new Setting(containerEl).setName("Links to papers").setHeading();
		new Setting(containerEl)
			.setName("Paper search trigger")
			.setDesc("Typing this in a note opens a paper search that inserts [[note|Author et al. (year)]]. Empty = off.")
			.addText((t) =>
				t.setValue(links.trigger).onChange(async (v) => {
					links.trigger = v;
					await save();
				}),
			);
		new Setting(containerEl)
			.setName("Paper search inserts")
			.setDesc("Display text used when you press Enter in the paper search. Shift+Enter asks each time.")
			.addDropdown((d) =>
				d
					.addOption("shortcut", "Author et al. (year)")
					.addOption("title", "Title")
					.addOption("title-year", "Title (year)")
					.addOption("alias", "First alias (else Author et al. (year))")
					.addOption("plain", "No display text ([[note]])")
					.setValue(links.insertAs)
					.onChange(async (v) => {
						links.insertAs = v as typeof links.insertAs;
						await save();
					}),
			);
		new Setting(containerEl)
			.setName("Citation trigger")
			.setDesc("Typing this opens a paper search that inserts a Pandoc citation [@citekey]. Empty = off.")
			.addText((t) =>
				t.setValue(links.citeTrigger).onChange(async (v) => {
					links.citeTrigger = v;
					await save();
				}),
			);

		// ---- Export ----
		new Setting(containerEl)
			.setName("Export templates")
			.setHeading()
			.setDesc(
				createFragment((f) => {
					f.appendText('Liquid templates for "Export…" on selected papers, in addition to the built-in ones (Liquid syntax: shopify.github.io/liquid). Variables:');
					f.createEl("pre", {
						cls: "pm-settings-code",
						text: [
							"papers        list of the selected papers (table order); also: count, today",
							"{% for p in papers %} … {% endfor %}",
							"p.title  p.authors (list)  p.authorsText  p.year  p.shortcut (Author et al. (year))",
							"p.reference  p.bibtex  p.citekey  p.url  p.link ([[note|shortcut]])  p.path",
							"p.status  p.rating  p.tags (list)  p.collection  p.abstract",
							"p.summary (text of the [!summary] callout)  p.body (note without properties)",
							"p.fm.<property>  any property of the note, e.g. p.fm.venue",
						].join("\n"),
					});
				}),
			);
		settings.export.templates.forEach((tpl, i) => {
			new Setting(containerEl)
				.setClass("pm-template-editor")
				.addText((t) =>
					t.setPlaceholder("Name").setValue(tpl.name).onChange(async (v) => {
						tpl.name = v;
						await save();
					}),
				)
				.addTextArea((t) => {
					t.inputEl.rows = 5;
					t.inputEl.addClass("pm-settings-template");
					t.setValue(tpl.template).onChange(async (v) => {
						tpl.template = v;
						await save();
					});
				})
				.addExtraButton((b) =>
					b.setIcon("trash").setTooltip("Remove").onClick(async () => {
						settings.export.templates.splice(i, 1);
						await save();
						this.refresh();
					}),
				);
		});
		new Setting(containerEl).addButton((b) =>
			b.setButtonText("Add template").onClick(async () => {
				settings.export.templates.push({
					name: "My template",
					template: "{% for p in papers -%}\n- {{ p.link }}: {{ p.summary }}\n{% endfor -%}",
				});
				await save();
				this.refresh();
			}),
		);

		// ---- PDF ----
		containerEl = panes.integrations;
		new Setting(containerEl).setName("PDFs").setHeading();
		new Setting(containerEl)
			.setName("Citation popover")
			.setDesc("Hovering a citation link in a PDF shows the bibliography entry with buttons to open the paper or import it. If PDF++ shows its own popover, the buttons are added there.")
			.addToggle((t) =>
				t.setValue(settings.pdf.citationHover).onChange(async (v) => {
					settings.pdf.citationHover = v;
					await save();
				}),
			);

		// ---- MCP ----
		const mcp = settings.mcp;
		new Setting(containerEl)
			.setName("MCP server")
			.setHeading()
			.setDesc("Lets AI clients that speak MCP (Claude Desktop, Claude Code, Cursor, …) search, read, tag, update and import papers in this vault. Runs on this computer only (127.0.0.1), desktop app only.");
		const server = this.plugin.mcp;
		const state = new Setting(containerEl).setName("Enable MCP server");
		const portRow = new Setting(containerEl).setName("Port");
		let portInput: HTMLInputElement;
		const restart = async () => {
			await server.restart();
			updateServer();
		};
		state.addToggle((t) => t.setValue(mcp.enabled).onChange(async (enabled) => {
			mcp.enabled = enabled;
			await save();
			await restart();
		}));
		portRow.addText((t) => {
			portInput = t.inputEl;
			t.setValue(String(mcp.port));
			t.inputEl.addEventListener("change", () => {
				const port = Number(t.getValue());
				if (!Number.isInteger(port) || port <= 1024 || port >= 65536) {
					t.setValue(String(mcp.port));
					portRow.setDesc("Use a port between 1025 and 65535.");
					return;
				}
				portRow.setDesc("");
				mcp.port = port;
				updateServer();
				void save();
			});
		}).addButton((b) => b.setButtonText("Restart server").onClick(() => {
			portInput.blur();
			void restart();
		}));
		new Setting(containerEl)
			.setName("Access token")
			.setDesc("Optional. If set, clients must send it as \"Authorization: Bearer <token>\".")
			.addComponent((el) =>
				new SecretComponent(this.app, el).setValue(mcp.tokenSecret).onChange(async (v) => {
					mcp.tokenSecret = v ?? "";
					updateServer();
					await save();
				}),
			);
		const client = new Setting(containerEl).setClass("pm-setting-stacked").setName("Client configuration");
		let command = "";
		let config = "";
		const updateServer = () => {
			const url = `http://127.0.0.1:${server.activePort ?? mcp.port}/mcp`;
			state.setDesc(server.running
				? `Running at ${url}${server.pending ? ". Changes pending. Restart the server to apply the new port or token." : ""}`
				: "Not running.");
			config = JSON.stringify({ mcpServers: { "paper-manager": { type: "http", url } } }, null, 2);
			command = `claude mcp add --transport http paper-manager ${url}`;
			client.setDesc(createFragment((f) => {
				f.appendText("Claude Code:");
				f.createEl("pre", { cls: "pm-settings-code", text: command });
				f.appendText("Other clients (JSON):");
				f.createEl("pre", { cls: "pm-settings-code", text: config });
			}));
		};
		updateServer();
		client.addButton((b) => b.setButtonText("Copy command").onClick(async () => {
			await navigator.clipboard.writeText(command);
			new Notice("Command copied.");
		})).addButton((b) => b.setButtonText("Copy JSON").onClick(async () => {
			await navigator.clipboard.writeText(config);
			new Notice("MCP client configuration copied.");
		}));

		// ---- Properties ----
		containerEl = panes.general;
		new Setting(containerEl)
			.setName("Properties")
			.setHeading()
			.setDesc("Which frontmatter properties hold the paper data. Several comma-separated names may be given: the first one found in a note is read.");
		for (const key of Object.keys(PROPERTY_LABELS) as (keyof PropertyMap)[]) {
			const [name, desc] = PROPERTY_LABELS[key];
			new Setting(containerEl)
				.setName(name)
				.setDesc(desc)
				.addText((t) =>
					t.setValue(settings.properties[key]).onChange(async (v) => {
						settings.properties[key] = v.trim() || DEFAULT_SETTINGS.properties[key];
						await save();
					}),
				);
		}
		// Keep each heading and its rows together in both the native and legacy layouts.
		for (const pane of Object.values(panes)) {
			let section: HTMLElement | undefined;
			for (const row of Array.from(pane.children)) {
				if (!section || row.hasClass("setting-item-heading")) section = pane.createEl("section", { cls: "pm-settings-section" });
				section.appendChild(row);
			}
		}
		this.containerEl.scrollTop = scroll;
	}

	/** Summarizer instructions: built-in, or a vault note created from them. */
	private renderPromptSetting(containerEl: HTMLElement): void {
		const sum = this.plugin.settings.summarizer;
		const path = sum.promptPath.trim();
		const file = path ? this.app.vault.getAbstractFileByPath(normalizePath(path)) : null;
		const useBuiltIn = async () => {
			sum.promptPath = "";
			await this.plugin.saveSettings();
			this.refresh();
		};
		const create = async () => {
			await createPromptFile(this.plugin);
			this.refresh();
		};
		const setting = new Setting(containerEl).setName("Instructions");
		if (!path) {
			setting
				.setDesc("Using the built-in instructions. To change them, create a prompt note: it starts as a copy of the built-in text, explains its format at the top, and keeps working after you move or rename it.")
				.addButton((b) => b.setButtonText("Create prompt note").setCta().onClick(create));
		} else if (file instanceof TFile) {
			setting
				.setDesc(`Using your prompt note "${file.path}". Moves and renames are followed.`)
				.addButton((b) => b.setButtonText("Open").onClick(() => void this.app.workspace.getLeaf("tab").openFile(file)))
				.addButton((b) => b.setButtonText("Use built-in").onClick(useBuiltIn));
		} else {
			setting
				.setDesc(`The prompt note "${path}" doesn't exist, so summaries would fail. Choose another note below, create a new one, or go back to the built-in instructions.`)
				.addButton((b) => b.setButtonText("Create prompt note").onClick(create))
				.addButton((b) => b.setButtonText("Use built-in").onClick(useBuiltIn));
		}
		new Setting(containerEl)
			.setName("Or use an existing note")
			.setDesc("Frontmatter and %% comments %% are not sent. Write {{pdf_markdown}} where the paper text should go; without it, the paper text is sent after the instructions.")
			.addText((t) => {
				new StringSuggest(this.app, t.inputEl, () => this.app.vault.getMarkdownFiles().map((f) => f.path).sort());
				t.setPlaceholder("path/to/note.md").setValue(path).onChange(async (v) => {
					sum.promptPath = v.trim();
					await this.plugin.saveSettings();
				});
				t.inputEl.addEventListener("change", () => this.refresh());
			});
	}
}

/** Resolves any CSS color (hex, name, var(--x), rgb()) to #rrggbb in the context of an element. */
function cssColorToHex(color: string, context: HTMLElement): string | null {
	if (!color.trim()) return null;
	if (/^#[0-9a-f]{6}$/i.test(color)) return color;
	// Probe in the document body: theme variables are defined there, and the settings pane may not be attached yet.
	const probe = (context.isConnected ? context : activeDocument.body).createSpan();
	probe.style.color = color;
	const resolved = getComputedStyle(probe).color;
	probe.remove();
	const m = /rgba?\((\d+),\s*(\d+),\s*(\d+)/.exec(resolved);
	if (!m || !probe.style.color) return null;
	return "#" + [m[1], m[2], m[3]].map((n) => Number(n).toString(16).padStart(2, "0")).join("");
}

const REASONING_LABEL: Record<ReasoningEffort, string> = {
	default: "Reasoning: model default",
	none: "Reasoning: off",
	low: "Reasoning: low",
	medium: "Reasoning: medium",
	high: "Reasoning: high",
};

/** Reasoning effort and requests at once, next to a model picker. */
function addRunOptions(
	setting: Setting,
	getReasoning: () => ReasoningEffort,
	setReasoning: (v: ReasoningEffort) => void,
	getParallel: () => number,
	setParallel: (v: number) => void,
	save: () => Promise<void>,
): void {
	setting.settingEl.addClass("pm-setting-stacked");
	setting.addDropdown((d) => {
		for (const e of REASONING_EFFORTS) d.addOption(e, REASONING_LABEL[e]);
		d.selectEl.setAttr("aria-label", "Reasoning effort. Models or endpoints without such a setting ignore it.");
		d.setValue(getReasoning()).onChange(async (v) => {
			setReasoning(v as ReasoningEffort);
			await save();
		});
	});
	setting.addDropdown((d) => {
		for (let n = 1; n <= 8; n++) d.addOption(String(n), `${n} at once`);
		d.selectEl.setAttr("aria-label", "Most requests to the model at the same time");
		d.setValue(String(getParallel())).onChange(async (v) => {
			setParallel(Number(v));
			await save();
		});
	});
}
