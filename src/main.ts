/**
 * Plugin entry point. Holds shared state (settings, event bus, job manager) and registers the
 * feature modules. Each feature lives in src/features/<name>/ and exposes a register function;
 * actions other features need are exposed as run* methods here (no feature imports another).
 */
import { Events, Notice, Plugin, TFile, type WorkspaceLeaf } from "obsidian";
import { copyReferences, openSideBySide } from "./core/actions";
import { EmbeddingIndex } from "./core/embeddings";
import { JobManager } from "./core/jobs";
import { isPaper, readPaper } from "./core/paper";
import { mergeSettings, type PaperManagerSettings, type ViewFilter } from "./core/settings";
import { PaperManagerSettingTab } from "./core/settings-tab";
import { registerBaseView } from "./features/base-view";
import { registerBibtex } from "./features/bibtex";
import { registerChecklistSync } from "./features/checklist";
import { registerCollections } from "./features/collections";
import { registerDeletePaper } from "./features/delete-paper";
import { registerDocumentImport } from "./features/document-import";
import { openExport } from "./features/export";
import { findPdfs, registerFindPdf } from "./features/find-pdf";
import { openImport, type ImportContext } from "./features/import";
import { registerLinkSuggest } from "./features/link-suggest";
import { addSection, fillProperty, registerLlmTools, rewriteSection, suggestTags } from "./features/llm-tools";
import { registerMcp, type McpServer } from "./features/mcp";
import { registerNoteBar } from "./features/note-bar";
import { registerOpenCursor } from "./features/open-cursor";
import { registerPanels } from "./features/panels";
import { registerPdfCite } from "./features/pdf-cite";
import { summarizePapers } from "./features/summarizer";
import { registerPromptFileTracking } from "./features/summarizer/prompt-file";

export default class PaperManagerPlugin extends Plugin {
	settings!: PaperManagerSettings;
	/** Plugin-wide events. "settings-changed" fires after every settings save. */
	readonly events = new Events();
	/** Background jobs with status bar progress (import, summaries, LLM tasks). */
	jobs!: JobManager;
	mcp!: McpServer;
	/** Semantic search index (embedding model from the settings). */
	embeddings!: EmbeddingIndex;
	settingTab!: PaperManagerSettingTab;

	async onload(): Promise<void> {
		this.settings = mergeSettings((await this.loadData()) as Partial<PaperManagerSettings> | null);
		this.settingTab = new PaperManagerSettingTab(this.app, this);
		this.addSettingTab(this.settingTab);
		this.jobs = new JobManager(this);
		this.embeddings = new EmbeddingIndex(this);

		registerBaseView(this);
		registerNoteBar(this);
		registerCollections(this);
		registerOpenCursor(this);
		registerBibtex(this);
		registerDocumentImport(this);
		registerChecklistSync(this);
		registerLinkSuggest(this);
		registerPdfCite(this);
		registerLlmTools(this);
		registerFindPdf(this);
		registerPanels(this);
		registerDeletePaper(this);
		registerPromptFileTracking(this);
		this.mcp = registerMcp(this);
		this.registerCommands();
	}

	async saveSettings(): Promise<void> {
		await this.saveData(this.settings);
		this.events.trigger("settings-changed");
	}

	/** Opens the paper import dialog (Feature 3). */
	runImport(context: ImportContext = {}): void {
		openImport(this, context);
	}

	/** Summarizes the given papers with the configured LLM (Feature 4). */
	runSummarize(files: TFile[]): void {
		summarizePapers(this, files);
	}

	runExport(files: TFile[]): void {
		openExport(this, files);
	}

	runFindPdf(files: TFile[]): void {
		findPdfs(this, files);
	}

	runSuggestTags(files: TFile[]): void {
		suggestTags(this, files);
	}

	runFillProperty(files: TFile[]): void {
		fillProperty(this, files);
	}

	/** Keep first-load requests scoped to the leaf opening the chosen Base. */
	private pendingTables = new WeakMap<WorkspaceLeaf, { filter: Partial<ViewFilter>; paths?: string[] }>();

	private async openTable(base: TFile, filter: Partial<ViewFilter>, paths?: string[]): Promise<void> {
		const leaf = this.app.workspace.getLeaf("tab");
		this.pendingTables.set(leaf, { filter, paths });
		await leaf.openFile(base);
	}

	takeTableRequest(root: HTMLElement) {
		const leaf = this.app.workspace.getLeavesOfType("bases").find((l) => l.view.containerEl.contains(root));
		if (!leaf) return;
		const request = this.pendingTables.get(leaf);
		this.pendingTables.delete(leaf);
		return request;
	}

	/**
	 * Shows the papers with a tag: in an open paper table if there is one, otherwise in the first .base
	 * file that uses the Papers view, otherwise in Obsidian's search.
	 */
	async showPapersWithTag(tag: string): Promise<void> {
		const filter: Partial<ViewFilter> = { tags: [tag], search: "" };
		const open = this.app.workspace.getLeavesOfType("bases").find((l) => l.view.containerEl.querySelector(".pm-view"));
		if (open) {
			await this.app.workspace.revealLeaf(open);
			this.events.trigger("apply-filter", filter, open.view.containerEl.querySelector(".pm-view"));
			return;
		}
		const base = await this.findPaperBase();
		if (base) {
			await this.openTable(base, filter);
			return;
		}
		const search = (this.app as unknown as { internalPlugins?: { getPluginById(id: string): { instance?: { openGlobalSearch(q: string): void } } | null } }).internalPlugins?.getPluginById("global-search")?.instance;
		search?.openGlobalSearch(`tag:#${tag}`);
	}

	/** Opens the paper table without in-view filters and selects the given papers. */
	async selectInTable(files: TFile[]): Promise<void> {
		const paths = files.map((f) => f.path);
		const filter: Partial<ViewFilter> = { tags: [], statuses: [], collection: "", search: "" };
		const open = this.app.workspace.getLeavesOfType("bases").find((l) => l.view.containerEl.querySelector(".pm-view"));
		if (open) {
			await this.app.workspace.revealLeaf(open);
			this.events.trigger("apply-filter", filter, open.view.containerEl.querySelector(".pm-view"));
			this.events.trigger("select-papers", paths, open.view.containerEl.querySelector(".pm-view"));
			return;
		}
		const base = await this.findPaperBase();
		if (!base) {
			new Notice('No base uses the Papers view yet. Set a base view\'s layout to "Papers" first.');
			return;
		}
		await this.openTable(base, filter, paths);
	}

	/** The first .base file that contains a Papers view. */
	private async findPaperBase(): Promise<TFile | null> {
		for (const file of this.app.vault.getFiles().filter((f) => f.extension === "base")) {
			if ((await this.app.vault.cachedRead(file)).includes("paper-manager-table")) return file;
		}
		return null;
	}

	runAddSection(file: TFile): void {
		addSection(this, file);
	}

	runRewriteSection(file: TFile): void {
		void rewriteSection(this, file);
	}

	private registerCommands(): void {
		const activePaper = () => {
			const file = this.app.workspace.getActiveFile();
			return file && isPaper(this.app, file, this.settings) ? file : null;
		};
		const forActivePaper = (id: string, name: string, run: (file: TFile) => void) =>
			this.addCommand({
				id,
				name,
				checkCallback: (checking) => {
					const file = activePaper();
					if (!file) return false;
					if (!checking) run(file);
					return true;
				},
			});
		forActivePaper("copy-reference", "Copy scientific reference of the current paper", (f) => void copyReferences(this.app, this.settings, [f]));
		forActivePaper("open-side-by-side", "Open PDF and note of the current paper side by side", (f) =>
			void openSideBySide(this.app, readPaper(this.app, f, this.settings)),
		);
		forActivePaper("summarize-paper", "Summarize the current paper", (f) => this.runSummarize([f]));
		forActivePaper("export-paper", "Export the current paper with a template", (f) => this.runExport([f]));
		this.addCommand({
			id: "import-papers",
			name: "Import papers",
			callback: () => this.runImport(),
		});
	}
}
