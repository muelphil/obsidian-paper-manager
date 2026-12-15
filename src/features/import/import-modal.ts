/**
 * The import dialog. All state lives in an ImportSession, so the modal can be closed while the
 * import job runs in the background and be reopened from the status bar.
 *
 * Steps: 1 input + options -> 2 check what was found -> 3 import -> 4 (optional) PDFs for papers
 * whose PDF is gated.
 */
import { editFrontmatter } from "../../core/frontmatter";
import { Modal, Notice, Setting, TFile, setIcon } from "obsidian";
import { attachPdf } from "../../core/attach-pdf";
import { hasLibraryProxy, viaLibrary } from "../../core/library-proxy";
import { Job, type ItemState } from "../../core/jobs";
import { readPaper, resolvePdf } from "../../core/paper";
import { renderCollectionChooser } from "../../core/collections";
import { folderSuggest } from "../../core/suggest";
import type PaperManagerPlugin from "../../main";
import { extractCitationLines, extractReferences, extractTitles } from "./parse";
import { LibraryIndex, resolveBibtex, resolveCitations, resolveReferences, resolveTitles } from "./resolve";
import type { ImportMode } from "../../core/settings";
import { applyApiKeys } from "./sources/keys";
import type { Candidate, CandidateState, ImportOptions, ImportResult } from "./types";
import { PaperWriter } from "./writer";
import { getBinary } from "../../core/http";
import { multiPdfDropZone, type DropTarget, type MultiDropZone } from "./pdf-drop";

/** A paper note without a PDF, as listed in step 4. */
export interface PdfPaper {
	file: TFile;
	title: string;
	byline: string;
	doi: string;
	arxivId: string;
	/** Page where the user can get the PDF. */
	page: string;
	/** Imported now (its PDF is gated), rather than already in the vault. */
	imported: boolean;
}

export class ImportSession {
	step: 1 | 2 | 3 | 4 = 1;
	/** Papers shown in step 4 (no PDF after the import, new or already in the vault). */
	pdfPapers: PdfPaper[] = [];
	text = "";
	mode: ImportMode;
	options: ImportOptions;
	/** Dialog title, e.g. "Import papers from <note>". */
	title = "Import papers";
	/** Runs once when the import job finished, with every input mapped to its note. */
	onFinished?: (results: ImportResult[]) => Promise<string | void>;
	/** Message returned by onFinished, shown in step 3. */
	finishedMessage = "";
	candidates: Candidate[] = [];
	job: Job | null = null;
	results: ImportResult[] = [];
	/** Note of each job item (created or already existing), by item index. */
	itemFiles: (TFile | null)[] = [];
	/** Page where the user can get the PDF themselves, for imported papers without one. */
	itemPdfPages: (string | undefined)[] = [];
	/** Candidate of each job item, by item index. */
	itemCandidates: Candidate[] = [];

	constructor(
		plugin: PaperManagerPlugin,
		defaults: { folder?: string; text?: string; mode?: ImportMode; candidates?: Candidate[] },
	) {
		const s = plugin.settings.import;
		this.mode = defaults.mode ?? s.mode;
		this.text = defaults.text ?? "";
		if (defaults.candidates) {
			this.candidates = defaults.candidates;
			this.step = 2;
		}
		this.options = {
			noteFolder: s.noteFolder || defaults.folder || "",
			pdfFolder: s.pdfFolder,
			downloadPdf: s.downloadPdf,
		};
	}
}

const STATE_LABEL: Record<CandidateState, string> = {
	new: "new",
	exists: "in vault",
	uncertain: "check",
	notfound: "not found",
	error: "error",
};

const ITEM_ICON: Record<ItemState, string> = {
	pending: "circle",
	running: "loader",
	done: "check",
	failed: "x",
	skipped: "minus",
};

export class ImportModal extends Modal {
	private unsubscribe: (() => void) | null = null;
	/** Papers whose abstract is shown in step 2. */
	private openAbstracts = new Set<Candidate>();

	constructor(
		private plugin: PaperManagerPlugin,
		private session: ImportSession,
	) {
		super(plugin.app);
		this.modalEl.addClass("pm-import-modal");
	}

	onOpen(): void {
		this.render();
	}

	onClose(): void {
		this.detachJob();
		this.contentEl.empty();
		const job = this.session.job;
		if (job && !job.finished) {
			new Notice("The import continues in the background. Click the status bar entry to reopen it.");
		}
	}

	private detachJob(): void {
		this.unsubscribe?.();
		this.unsubscribe = null;
	}

	private render(): void {
		this.detachJob();
		this.contentEl.empty();
		if (this.session.step === 1) this.renderInput();
		else if (this.session.step === 2) this.renderPreview();
		else if (this.session.step === 3) this.renderProgress();
		else this.renderPdfs();
	}

	private steps(active: number): void {
		const el = this.contentEl.createDiv("pm-import-steps");
		["Input", "Check", "Import", "PDFs"].forEach((name, i) => {
			el.createSpan({ cls: "pm-import-step" + (i + 1 === active ? " is-active" : ""), text: `${i + 1}  ${name}` });
		});
	}

	// ---- Step 1 ----------------------------------------------------------

	private renderInput(): void {
		const s = this.session;
		this.setTitle(this.session.title);
		this.steps(1);

		const area = this.contentEl.createEl("textarea", { cls: "pm-import-text" });
		area.rows = 9;
		area.value = s.text;
		const hint = this.contentEl.createDiv("pm-import-hint");
		const texts: Record<ImportMode, [string, string]> = {
			ids: [
				"Paste text containing links or identifiers:\nhttps://arxiv.org/abs/2407.11005\n2310.11511\nhttps://aclanthology.org/2023.acl-long.557/\nhttps://doi.org/10.1145/3626772.3657660",
				"Recognized: arXiv (also alphaXiv, Hugging Face papers), ACL Anthology, OpenReview, bioRxiv / medRxiv, PubMed / PMC / Europe PMC, PMLR, NeurIPS, CVF, DBLP, HAL, SSRN, Zenodo, DOIs, and article pages of major publishers (IEEE, ACM, Springer, Elsevier, Wiley, Nature, …).",
			],
			titles: [
				"One paper title per line:\nSelf-RAG: Learning to Retrieve, Generate, and Critique through Self-Reflection",
				"Titles are searched on arXiv, OpenAlex and Semantic Scholar; uncertain matches are flagged for you to check.",
			],
			references: [
				"One reference per line (or per paragraph), e.g. copied from a paper's bibliography:\nLewis, P., et al. 2020. Retrieval-augmented generation for knowledge-intensive NLP tasks. NeurIPS.",
				"Each entry is matched with Crossref's reference search (plus any arXiv id / DOI it contains).",
			],
			bibtex: [
				"Paste BibTeX entries:\n@inproceedings{lewis2020rag, title = {Retrieval-Augmented Generation for …}, …}",
				"Entries with an arXiv id or DOI get full metadata; others are imported as written (with an arXiv PDF if one is found).",
			],
		};
		const placeholder = () => {
			area.placeholder = texts[s.mode][0];
			hint.setText(texts[s.mode][1]);
		};
		placeholder();
		area.addEventListener("input", () => (s.text = area.value));

		new Setting(this.contentEl)
			.setName("Find papers by")
			.addDropdown((d) =>
				d
					.addOption("ids", "Links and identifiers in the text")
					.addOption("titles", "Titles, one per line")
					.addOption("references", "Reference list entries")
					.addOption("bibtex", "BibTeX entries")
					.setValue(s.mode)
					.onChange((v) => {
						s.mode = v as ImportMode;
						placeholder();
					}),
			);
		const load = this.contentEl.createEl("a", { cls: "pm-link-button", text: "Load text from a file (.bib, .txt, .md)…" });
		load.addEventListener("click", () => {
			const input = createEl("input", { type: "file", attr: { accept: ".bib,.txt,.md,.ris" } });
			input.addEventListener("change", () => void (async () => {
				const file = input.files?.[0];
				if (!file) return;
				s.text = await file.text();
				area.value = s.text;
				if (/\.bib$/i.test(file.name)) {
					s.mode = "bibtex";
					this.render();
				}
			})());
			input.click();
		});

		const collection = new Setting(this.contentEl)
			.setName("Collection")
			.setDesc("Folder for the new paper notes.");
		const chooser = collection.controlEl.createDiv("pm-collections");
		const choose = (path: string) => {
			s.options.noteFolder = path;
			renderCollectionChooser(chooser, this.plugin, path, choose);
		};
		choose(s.options.noteFolder);
		new Setting(this.contentEl)
			.setName("Download PDFs")
			.setDesc("Saves the PDF where one is openly available and links it in the note.")
			.addToggle((t) => t.setValue(s.options.downloadPdf).onChange((v) => (s.options.downloadPdf = v)))
			.addText((t) => {
				folderSuggest(this.app, t.inputEl);
				t.setPlaceholder("PDF folder").setValue(s.options.pdfFolder).onChange((v) => (s.options.pdfFolder = v.trim()));
			});

		new Setting(this.contentEl).addButton((b) =>
			b
				.setButtonText("Find papers")
				.setCta()
				.onClick(() => void this.lookup()),
		);
		window.setTimeout(() => area.focus(), 0);
	}

	private async lookup(): Promise<void> {
		const s = this.session;
		const counts: Record<ImportMode, () => number> = {
			ids: () => extractReferences(s.text).length,
			titles: () => extractTitles(s.text).length,
			references: () => extractCitationLines(s.text).length,
			bibtex: () => (s.text.match(/@\w+\s*\{/g) ?? []).length,
		};
		const total = counts[s.mode]();
		if (total === 0) {
			new Notice("Nothing found in the text for the chosen kind of input.");
			return;
		}
		// Remember the choices for next time.
		const saved = this.plugin.settings.import;
		saved.mode = s.mode;
		saved.downloadPdf = s.options.downloadPdf;
		saved.pdfFolder = s.options.pdfFolder;
		void this.plugin.saveSettings();

		this.contentEl.empty();
		this.setTitle(s.title);
		this.steps(2);
		const status = this.contentEl.createDiv({ cls: "pm-import-wait", text: `Looking up ${total} paper${total === 1 ? "" : "s"}…` });
		const onProgress = (done: number, of: number) => status.setText(`Looking up papers… ${done}/${of}`);
		try {
			applyApiKeys(this.app, this.plugin.settings);
			const index = new LibraryIndex(this.app, this.plugin.settings);
			if (s.mode === "ids") s.candidates = await resolveReferences(extractReferences(s.text), index, onProgress);
			else if (s.mode === "titles") s.candidates = await resolveTitles(extractTitles(s.text), index, onProgress);
			else if (s.mode === "references") s.candidates = await resolveCitations(extractCitationLines(s.text), index, onProgress);
			else s.candidates = await resolveBibtex(s.text, index, onProgress);
			s.step = 2;
		} catch (e) {
			console.error("Paper Manager++: lookup failed", e);
			new Notice(`Lookup failed: ${e instanceof Error ? e.message : String(e)}`);
			s.step = 1;
		}
		this.render();
	}
	// ---- Step 2 ----------------------------------------------------------

	private renderPreview(): void {
		const s = this.session;
		this.setTitle(this.session.title);
		this.steps(2);

		const count = (state: CandidateState) => s.candidates.filter((c) => c.state === state).length;
		const parts = [
			`${count("new")} new`,
			count("exists") ? `${count("exists")} already in the vault` : "",
			count("uncertain") ? `${count("uncertain")} to check` : "",
			count("notfound") + count("error") ? `${count("notfound") + count("error")} not found` : "",
		].filter(Boolean);
		const hint = this.contentEl.createDiv("pm-import-hint pm-import-hint-row");
		hint.createSpan({ text: `Found ${s.candidates.length}: ${parts.join(", ")}. Select the papers to import.` });
		const withAbstract = s.candidates.filter((c) => abstractOf(c));
		const toggleAll = hint.createEl("a", { cls: "pm-inline-action" });

		const table = this.contentEl.createDiv("pm-import-table-wrap").createEl("table", { cls: "pm-import-table" });
		const head = table.createEl("thead").createEl("tr");
		// Header checkbox: (de)select every paper that can be imported.
		const allBox = head.createEl("th", { cls: "pm-import-check-col" }).createEl("input", { type: "checkbox" });
		allBox.setAttr("aria-label", "Select all");
		const rowBoxes: { c: Candidate; box: HTMLInputElement }[] = [];
		const syncAll = () => {
			// Rows that were not found do not count: "all" means every paper that can be imported.
			const selectable = rowBoxes.filter((r) => !r.box.disabled && importable(r.c));
			allBox.disabled = selectable.length === 0;
			const n = selectable.filter((r) => r.c.selected).length;
			allBox.checked = n > 0 && n === selectable.length;
			allBox.indeterminate = n > 0 && n < selectable.length;
		};
		allBox.addEventListener("change", () => {
			for (const r of rowBoxes) {
				// Papers already in the vault are linked anyway; select-all does not import them again.
				if (r.box.disabled || r.c.existing || !importable(r.c)) continue;
				r.c.selected = allBox.checked;
				r.box.checked = allBox.checked;
			}
			updateButton();
			syncAll();
		});
		for (const label of ["Paper", "Source", "Status"]) head.createEl("th", { text: label });
		head.createEl("th", { cls: "pm-import-expand-col", attr: { "aria-label": "Abstract" } });
		const body = table.createEl("tbody");

		/** Shows or hides the abstract of each row; redraws the "Show all abstracts" link. */
		const toggles = new Map<Candidate, (open: boolean) => void>();
		const drawToggleAll = () => {
			const allOpen = withAbstract.length > 0 && withAbstract.every((c) => this.openAbstracts.has(c));
			toggleAll.setText(allOpen ? "Hide all abstracts" : "Show all abstracts");
			toggleAll.toggle(withAbstract.length > 0);
		};
		toggleAll.addEventListener("click", () => {
			const open = !withAbstract.every((c) => this.openAbstracts.has(c));
			for (const c of withAbstract) toggles.get(c)?.(open);
			drawToggleAll();
		});

		let importButton: HTMLButtonElement | null = null;
		const updateButton = () => {
			const n = s.candidates.filter((c) => c.selected && !c.existing).length;
			// Importing from a note: papers already in the vault are linked even when nothing new is imported.
			const toLink = s.onFinished ? s.candidates.filter((c) => c.existing && c.anchor).length : 0;
			if (!importButton) return;
			const parts = [n ? `Import ${n} paper${n === 1 ? "" : "s"}` : "", toLink ? `${n ? "link" : "Link"} ${toLink} in the note` : ""].filter(Boolean);
			importButton.setText(parts.length ? parts.join(" and ") : "Nothing selected");
			importButton.disabled = parts.length === 0;
		};

		for (const c of s.candidates) {
			const tr = body.createEl("tr", { cls: `is-${c.state}` });
			const check = tr.createEl("td", { cls: "pm-import-check-col" }).createEl("input", { type: "checkbox" });
			// Papers already in the vault are not imported again; they are linked (document import) — shown
			// as checked and locked.
			check.checked = c.existing ? true : c.selected;
			check.disabled = !c.meta || !!c.existing;
			if (c.existing) check.setAttr("aria-label", "Already in your vault — not imported again");
			rowBoxes.push({ c, box: check });
			check.addEventListener("change", () => {
				c.selected = check.checked;
				updateButton();
				syncAll();
			});
			const paper = tr.createEl("td");
			// Found papers show their title; for the others the input is shown, so the user can see what failed.
			if (!c.meta) {
				paper.createDiv({ cls: "pm-import-title pm-import-failed", text: c.input });
				paper.createDiv({ cls: "pm-import-sub pm-import-failed", text: `Could not find this paper${c.message ? ` (${c.message})` : ""}.` });
			} else {
				paper.createDiv({ cls: "pm-import-title", text: c.meta.title });
				const year = /\d{4}/.exec(c.meta.date)?.[0] ?? "";
				const authors = c.meta.authors.slice(0, 3).join(", ") + (c.meta.authors.length > 3 ? " et al." : "");
				paper.createDiv({ cls: "pm-import-sub", text: [authors, year, c.meta.venue].filter(Boolean).join(" · ") });
			}
			if (c.meta && c.message) paper.createDiv({ cls: "pm-import-sub pm-import-message", text: c.message });
			tr.createEl("td", { cls: "pm-import-source", text: c.meta?.provider ?? "" });
			const badge = tr.createEl("td").createSpan({ cls: `pm-import-badge is-${c.state}`, text: STATE_LABEL[c.state] });
			if (c.existing) {
				const existing = c.existing;
				badge.addClass("is-clickable");
				badge.setAttr("aria-label", `Open ${existing.basename}`);
				badge.addEventListener("click", () => void this.app.workspace.getLeaf("tab").openFile(existing));
			}

			const expandCell = tr.createEl("td", { cls: "pm-import-expand-col" });
			const abstract = abstractOf(c);
			if (!abstract) {
				if (c.meta) expandCell.createSpan({ cls: "pm-import-expand is-empty", attr: { "aria-label": "No abstract available" } });
				continue;
			}
			const button = expandCell.createSpan({ cls: "pm-import-expand clickable-icon" });
			// Full-width row below the paper, across all columns.
			const detail = body.createEl("tr", { cls: "pm-import-abstract-row" });
			detail.createEl("td", { attr: { colspan: "5" } }).createDiv({ cls: "pm-import-abstract", text: abstract });
			const set = (open: boolean) => {
				if (open) this.openAbstracts.add(c);
				else this.openAbstracts.delete(c);
				detail.toggle(open);
				tr.toggleClass("is-open", open);
				setIcon(button, open ? "chevron-up" : "chevron-down");
				button.setAttr("aria-label", open ? "Hide abstract" : "Show abstract");
			};
			set(this.openAbstracts.has(c));
			toggles.set(c, set);
			button.addEventListener("click", () => {
				set(!this.openAbstracts.has(c));
				drawToggleAll();
			});
		}
		drawToggleAll();

		const buttons = new Setting(this.contentEl.createDiv("pm-import-buttons"));
		if (!s.onFinished) {
			buttons.addButton((b) =>
				b.setButtonText("Back").onClick(() => {
					s.step = 1;
					this.render();
				}),
			);
		}
		buttons.addButton((b) => {
			importButton = b.buttonEl;
			b.setCta().onClick(() => this.startImport());
		});
		updateButton();
		syncAll();
	}

	/** Bulk actions for the papers that still have no PDF (step 4). */
	private drawPdfActions(zone: MultiDropZone, missing: PdfPaper[]): void {
		const s = this.session;
		zone.extra.empty();
		zone.actions.empty();
		const settings = this.plugin.settings;
		const proxy = hasLibraryProxy(settings);
		zone.extra.createEl("p", {
			cls: "pm-gated-status",
			text: missing.length ? `${missing.length} of ${s.pdfPapers.length} papers still without a PDF.` : "Every paper has a PDF now.",
		});
		if (missing.length === 0) return;
		const button = (text: string, tooltip: string, onClick: () => void) => {
			const b = zone.actions.createEl("button", { text });
			b.setAttr("aria-label", tooltip);
			// A clicked button would keep the focus and look different from the others until the next click.
			b.addEventListener("mousedown", (evt) => evt.preventDefault());
			b.addEventListener("click", onClick);
		};
		const pages = missing.map((p) => p.page).filter(Boolean);
		if (pages.length) {
			button(`Open ${pages.length} in browser`, "Opens the publisher pages; download the PDFs there and drop them above", () => {
				for (const page of pages) window.open(page, "_blank");
			});
			if (proxy) {
				button(`Open ${pages.length} via institutional access`, "Opens the publisher pages through your institution's proxy", () => {
					for (const page of pages) window.open(viaLibrary(settings, page), "_blank");
				});
			}
		}
		const arxiv = missing.filter((p) => p.arxivId);
		if (arxiv.length) {
			button(`Use ${arxiv.length} arXiv preprint${arxiv.length === 1 ? "" : "s"}`, "Downloads the preprints; a preprint can differ from the published paper", () => {
				void Promise.all(arxiv.map((p) => this.useArxiv(p))).then(() => window.setTimeout(() => this.render(), 600));
			});
		}
		if (!proxy) {
			button("Set up institutional access", "Settings → Import → Institutional access proxy", () => {
				const appSettings = (this.app as unknown as { setting?: { open(): void; openTabById(id: string): void } }).setting;
				appSettings?.open();
				appSettings?.openTabById(this.plugin.manifest.id);
			});
		}
	}

	private existingPdf(file: TFile): TFile | null {
		return resolvePdf(this.app, readPaper(this.app, file, this.plugin.settings));
	}

	/** Downloads the paper's arXiv preprint and attaches it to its note. */
	private async useArxiv(p: PdfPaper): Promise<boolean> {
		const { file, arxivId: id } = p;
		if (!id) return false;
		try {
			const data = await getBinary(`https://arxiv.org/pdf/${id}`);
			if (!(await attachPdf(this.app, this.plugin.settings, file, new File([data], `${id}.pdf`, { type: "application/pdf" })))) return false;
			await editFrontmatter(this.app, file, (fm: Record<string, unknown>) => {
				fm.pdfSource = `arXiv ${id}`;
			});
			return true;
		} catch (e) {
			new Notice(`Could not download arXiv:${id}: ${e instanceof Error ? e.message : String(e)}`);
			return false;
		}
	}

	private startImport(): void {
		const s = this.session;
		if (!s.options.noteFolder && s.candidates.some((c) => c.selected)) {
			new Notice("Choose a collection folder for the new notes first (Settings → Import, or the input step).");
			if (!s.onFinished) {
				s.step = 1;
				this.render();
			}
			return;
		}
		const selected = s.candidates.filter((c) => c.selected && c.meta && !c.existing);
		const writer = new PaperWriter(this.app, this.plugin.settings);
		s.results = s.candidates
			.filter((c) => c.existing)
			.map((c) => ({ input: c.input, anchor: c.anchor, file: c.existing as TFile, created: false }));

		s.itemCandidates = selected;
		const job = new Job(
			"Import",
			selected.map((c) => c.meta?.title ?? c.input),
			async (i, running) => {
				const c = selected[i];
				if (!c.meta) return { state: "skipped" };
				const arxivId = c.useArxiv && !c.localPdf ? c.meta.arxivId : "";
				const result = await writer.write(
					arxivId ? { ...c.meta, pdfUrl: `https://arxiv.org/pdf/${arxivId}` } : c.meta,
					arxivId ? { ...s.options, downloadPdf: true } : s.options,
					(message) => running.progress(i, message),
					c.localPdf,
					arxivId ? `arXiv ${arxivId}` : undefined,
				);
				s.results.push({ input: c.input, anchor: c.anchor, file: result.file, created: result.created });
				s.itemFiles[i] = result.file;
				s.itemPdfPages[i] = result.created ? result.pdfPage : undefined;
				return { state: result.created ? "done" : "skipped", message: result.message };
			},
		);
		job.reopen = () => new ImportModal(this.plugin, s).open();
		// Exactly one new paper: open it when the import is done.
		const openSingle = () => {
			const created = s.results.filter((r) => r.created);
			if (created.length === 1) void this.app.workspace.getLeaf("tab").openFile(created[0].file);
		};
		if (!s.onFinished) job.on("finished", openSingle);
		if (s.onFinished) {
			const onFinished = s.onFinished;
			job.on("finished", async () => {
				openSingle();
				try {
					s.finishedMessage = (await onFinished(s.results)) || "";
				} catch (e) {
					console.error("Paper Manager++: after-import step failed", e);
					s.finishedMessage = `Linking failed: ${e instanceof Error ? e.message : String(e)}`;
				}
				job.trigger("update");
			});
		}
		s.job = job;
		s.step = 3;
		this.plugin.jobs.start(job);
		this.render();
	}

	// ---- Step 3 ----------------------------------------------------------

	/** Papers of this import without a PDF: imported ones and those that were already in the vault. */
	private withoutPdf(): PdfPaper[] {
		const s = this.session;
		const out: PdfPaper[] = [];
		const seen = new Set<string>();
		const add = (file: TFile | null | undefined, c: Candidate | undefined, imported: boolean, page = "") => {
			if (!file || seen.has(file.path) || this.existingPdf(file)) return;
			seen.add(file.path);
			const paper = readPaper(this.app, file, this.plugin.settings);
			const fm = this.app.metadataCache.getFileCache(file)?.frontmatter ?? {};
			const meta = c?.meta;
			const doi = meta?.doi || String(fm.doi ?? "");
			const authors = meta?.authors.length ? meta.authors : paper.authors;
			const year = (meta && /\d{4}/.exec(meta.date)?.[0]) || paper.year;
			out.push({
				file,
				title: meta?.title || paper.title || file.basename,
				byline: [authors.slice(0, 3).join(", ") + (authors.length > 3 ? " et al." : ""), year, meta?.venue].filter(Boolean).join(" · "),
				doi,
				arxivId: meta?.arxivId || String(fm.arxiv ?? fm.arxivId ?? ""),
				imported,
				page: page || meta?.url || paper.url || (doi ? `https://doi.org/${doi}` : ""),
			});
		};
		s.itemFiles.forEach((file, i) => add(file, s.itemCandidates[i], true, s.itemPdfPages[i]));
		for (const c of s.candidates) if (c.existing) add(c.existing, c, false);
		return out;
	}

	private renderProgress(): void {
		const s = this.session;
		const job = s.job;
		if (!job) return;
		this.setTitle(this.session.title);
		this.steps(3);

		const summary = this.contentEl.createDiv("pm-import-hint");
		const list = this.contentEl.createDiv("pm-import-progress");
		const buttons = this.contentEl.createDiv("pm-import-buttons");

		const draw = () => {
			const missing = job.finished ? this.withoutPdf() : [];
			summary.setText(
				job.finished
					? `Finished: ${job.items.filter((i) => i.state === "done").length} imported` +
							(job.failed ? `, ${job.failed} failed` : "") +
							(job.items.some((i) => i.state === "skipped") ? `, ${job.items.filter((i) => i.state === "skipped").length} skipped` : "") +
							"." +
							(s.finishedMessage ? ` ${s.finishedMessage}` : "") +
							(missing.length ? ` ${missing.length} paper${missing.length === 1 ? " has" : "s have"} no PDF.` : "")
					: `Importing… ${job.completed}/${job.items.length}`,
			);
			list.empty();
			job.items.forEach((item, index) => {
				const row = list.createDiv(`pm-import-item is-${item.state}`);
				setIcon(row.createSpan("pm-import-item-icon"), ITEM_ICON[item.state]);
				const text = row.createDiv("pm-import-item-text");
				const file = s.itemFiles[index];
				const title = text.createDiv({ cls: "pm-import-title", text: item.label });
				if (file) {
					title.addClass("is-clickable");
					title.addEventListener("click", () => void this.app.workspace.getLeaf("tab").openFile(file));
				}
				if (item.message) text.createDiv({ cls: "pm-import-sub", text: item.message });
			});

			buttons.empty();
			const setting = new Setting(buttons);
			if (job.finished) {
				setting.addButton((b) =>
					b
						.setButtonText("Copy note links")
						.setTooltip("Copies a list: each input (link, id or title) → a link to its note")
						.onClick(() => void this.copyMapping()),
				);
			}
			if (!job.finished) {
				setting
					.addButton((b) => b.setButtonText("Stop after current paper").onClick(() => job.cancel()))
					.addButton((b) => b.setButtonText("Run in background").setCta().onClick(() => this.close()));
				return;
			}
			setting.addButton((b) => {
				b.setButtonText("Done").onClick(() => {
					this.plugin.jobs.dismiss();
					this.close();
				});
				if (!missing.length) b.setCta();
			});
			if (missing.length) {
				setting.addButton((b) =>
					b
						.setButtonText(`Add ${missing.length} missing PDF${missing.length === 1 ? "" : "s"}`)
						.setCta()
						.onClick(() => {
							s.pdfPapers = missing;
							s.step = 4;
							this.render();
						}),
				);
			}
		};
		draw();
		const ref = job.on("update", draw);
		this.unsubscribe = () => job.offref(ref);
	}

	// ---- Step 4 (optional) -------------------------------------------------

	private renderPdfs(): void {
		const s = this.session;
		this.setTitle(this.session.title);
		this.steps(4);
		this.contentEl.createDiv({
			cls: "pm-import-hint",
			text: "Optional: these papers have no PDF. You can also add one later by dropping it on the paper in the paper table or into its note.",
		});
		const host = this.contentEl.createDiv("pm-gated-bar");
		const cells: (() => void)[] = [];
		const redraw = () => {
			for (const d of cells) d();
			this.drawPdfActions(zone, s.pdfPapers.filter((p) => !this.existingPdf(p.file)));
		};
		// The note's pdf property reaches the metadata cache a moment after it is written.
		const zone = multiPdfDropZone(host, () => this.resultTargets(), () => {
			redraw();
			window.setTimeout(redraw, 600);
		});

		const table = this.contentEl.createDiv("pm-import-table-wrap").createEl("table", { cls: "pm-import-table" });
		const head = table.createEl("thead").createEl("tr");
		for (const label of ["Paper", "PDF"]) head.createEl("th", { text: label });
		const body = table.createEl("tbody");
		for (const p of s.pdfPapers) {
			const { file, page } = p;
			const tr = body.createEl("tr");
			const paper = tr.createEl("td");
			const title = paper.createDiv({ cls: "pm-import-title is-clickable", text: p.title });
			title.addEventListener("click", () => void this.app.workspace.getLeaf("tab").openFile(file));
			paper.createDiv({ cls: "pm-import-sub", text: p.imported ? p.byline : [p.byline, "already in your vault"].filter(Boolean).join(" · ") });
			const td = tr.createEl("td", { cls: "pm-import-pdf" });
			const draw = () => {
				td.empty();
				const pdf = this.existingPdf(file);
				td.toggleClass("is-missing", !pdf);
				if (pdf) {
					setIcon(td.createSpan({ cls: "pm-pdf-ok", attr: { "aria-label": pdf.path } }), "check");
					return;
				}
				missingPdf(td, page, "and drop here", viaLibrary(this.plugin.settings, page), p.imported);
				if (p.arxivId) {
					const use = td.createEl("a", { cls: "pm-inline-action pm-cell-action", text: "or use the arXiv preprint" });
					use.setAttr("aria-label", `Preprint arXiv:${p.arxivId}; it may differ from the published version`);
					use.addEventListener("click", (evt) => {
						evt.stopPropagation();
						void this.useArxiv(p).then(() => window.setTimeout(redraw, 600));
					});
				}
			};
			cells.push(draw);
			const attach = async (dropped: File | undefined) => {
				if (dropped && (await attachPdf(this.app, this.plugin.settings, file, dropped))) window.setTimeout(redraw, 600);
			};
			td.addEventListener("click", (evt) => {
				if ((evt.target as HTMLElement).closest("a")) return;
				const input = createEl("input", { type: "file", attr: { accept: "application/pdf,.pdf" } });
				input.addEventListener("change", () => void attach(input.files?.[0]));
				input.click();
			});
			tr.addEventListener("dragover", (evt) => {
				if (!evt.dataTransfer?.types.includes("Files")) return;
				evt.preventDefault();
				tr.addClass("is-drop-target");
			});
			tr.addEventListener("dragleave", () => tr.removeClass("is-drop-target"));
			tr.addEventListener("drop", (evt) => {
				tr.removeClass("is-drop-target");
				if (!evt.dataTransfer?.files.length) return;
				evt.preventDefault();
				void attach(evt.dataTransfer.files[0]);
			});
		}
		redraw();

		const buttons = new Setting(this.contentEl.createDiv("pm-import-buttons"));
		buttons.addButton((b) =>
			b.setButtonText("Back").onClick(() => {
				s.step = 3;
				this.render();
			}),
		);
		buttons.addButton((b) =>
			b
				.setButtonText("Done")
				.setCta()
				.onClick(() => {
					this.plugin.jobs.dismiss();
					this.close();
				}),
		);
	}

	/** Papers of step 4 that dropped PDFs can be matched to. */
	private resultTargets(): DropTarget[] {
		const s = this.session;
		const out: DropTarget[] = [];
		for (const p of s.pdfPapers) {
			const file = p.file;
			out.push({
				label: file.basename,
				title: p.title,
				doi: p.doi,
				arxivId: p.arxivId,
				hasPdf: () => !!this.existingPdf(file),
				assign: (dropped) => attachPdf(this.app, this.plugin.settings, file, dropped),
			});
		}
		return out;
	}

	/** Markdown list mapping each input (link, id or title) to the note it belongs to. */
	private async copyMapping(): Promise<void> {
		const lines = this.session.results.map(
			(r) => `- ${r.input} → ${this.app.fileManager.generateMarkdownLink(r.file, "")}`,
		);
		if (lines.length === 0) {
			new Notice("Nothing to copy.");
			return;
		}
		await navigator.clipboard.writeText(lines.join("\n"));
		new Notice(`Copied mapping for ${lines.length} paper${lines.length === 1 ? "" : "s"}.`);
	}
}

/** Found, so it can be imported (rows that were not found are not counted by "Select all"). */
function importable(c: Candidate): boolean {
	return !!c.meta && c.state !== "notfound" && c.state !== "error";
}

/** The abstract as plain text (Crossref abstracts come as JATS markup). */
function abstractOf(c: Candidate): string {
	const raw = c.meta?.abstract ?? "";
	return raw.replace(/<[^>]+>/g, " ").replace(/^\s*abstract\s*/i, "").replace(/\s+/g, " ").trim();
}

/**
 * "PDF gated" cell: a warning line, then a dashed drop zone reading
 * "[Download manually](page) and <action>". Returns the zone so callers can wire drop/click.
 */
function missingPdf(el: HTMLElement, page: string, action: string, libraryPage = "", gated = true): HTMLElement {
	const box = el.createDiv("pm-pdf-missing");
	const head = box.createDiv({ cls: "pm-pdf-missing-head" });
	if (gated) head.setAttr("aria-label", "The publisher gives the PDF only to subscribing institutions, or blocks automatic downloads");
	setIcon(head.createSpan("pm-pdf-missing-icon"), gated ? "lock" : "file-x");
	head.createSpan({ text: gated ? "PDF gated" : "No PDF" });
	const zone = box.createDiv("pm-pdf-dropzone");
	setIcon(zone.createSpan("pm-pdf-dropzone-icon"), "upload");
	const text = zone.createSpan();
	if (page) {
		// With institutional access set up, the page opens through the institution's proxy.
		const target = libraryPage || page;
		const link = text.createEl("a", { text: "Download PDF", href: target, attr: { target: "_blank", rel: "noopener" } });
		link.setAttr("aria-label", libraryPage ? `Opens with institutional access: ${page}` : page);
		link.addEventListener("click", (evt) => evt.stopPropagation());
		text.appendText(` ${action}`);
	} else {
		text.appendText(action.replace(/^and /, "").replace(/^./, (ch) => ch.toUpperCase()));
	}
	return zone;
}
