/** Plugin settings: data model and defaults. The settings UI lives in settings-tab.ts. */

export interface StatusOption {
	name: string;
	/** Any CSS color (name, hex, var(--color-red)). Empty = no color. */
	color: string;
	/** Checkbox character for tasks linking to a paper with this status (" ", "x", "-", ">" …); empty = none. */
	char: string;
	/** Lucide icon shown in such checkboxes (and status menus); empty = default look. */
	icon: string;
}

/**
 * Maps the plugin's paper fields to frontmatter property names.
 * Each value may list several comma-separated candidates; the first one present in a note is read,
 * and the first one listed is written.
 */
export interface PropertyMap {
	title: string;
	authors: string;
	date: string;
	pdf: string;
	status: string;
	rating: string;
	tags: string;
	paperId: string;
	url: string;
}

/** In-view filter/sort state of the paper table. Also the payload of a saved view. */
export interface ViewFilter {
	tags: string[];
	statuses: string[];
	/** Folder path of the selected collection; "" = all. */
	collection: string;
	search: string;
	sort: { column: string; direction: "ASC" | "DESC" } | null;
}

export interface SavedView {
	name: string;
	icon: string;
	filter: ViewFilter;
}

export type OpenMode = "tab" | "split";

/** Display text of an inserted paper link. */
export type LinkFormat = "shortcut" | "title" | "title-year" | "alias" | "plain";

export type ImportMode = "ids" | "titles" | "references" | "bibtex";

export interface ImportSettings {
	/** Folder for new paper notes; empty = ask (defaults to the collection shown in the table). */
	noteFolder: string;
	pdfFolder: string;
	pdfBesideNote: boolean;
	downloadPdf: boolean;
	/**
	 * "ids": links and identifiers in the text; "titles": one title per line; "references": one
	 * reference-list entry per line; "bibtex": BibTeX entries.
	 */
	mode: ImportMode;
	/** Vault path of a Liquid template for new notes; empty = built-in template. */
	templatePath: string;
	/** Liquid pattern for the file name of notes and PDFs. */
	fileName: string;
	/** Secret names (Obsidian secret storage) of optional API keys. */
	openAlexKeySecret: string;
	semanticScholarKeySecret: string;
	/** Crossref Metadata Plus token (secret name); optional. */
	crossrefTokenSecret: string;
	/** Library proxy (host, prefix or pattern with {url}); empty = none. See core/library-proxy.ts. */
	libraryProxy: string;
}

export interface ChecklistMapping {
	/** Character inside the brackets: "x", " ", "-", "?", "/" … */
	char: string;
	/** Paper status for this checkbox state; empty = leave the status unchanged. */
	status: string;
}

export interface ExportTemplate {
	name: string;
	/** Liquid template; the variable `papers` is the list of selected papers. */
	template: string;
}

/** An OpenAI-compatible API endpoint. */
export interface LlmEndpoint {
	id: string;
	name: string;
	/** Base URL including the version path, e.g. https://api.openai.com/v1 */
	baseUrl: string;
	/** Name of the secret (Obsidian secret storage) that holds the API key; empty = no key. */
	secret: string;
	/** Models the endpoint reported, plus any added by hand. */
	models: string[];
}

/** Reasoning effort requested from the model; "default" sends nothing, "none" asks it not to reason. */
export type ReasoningEffort = "default" | "none" | "low" | "medium" | "high";
export const REASONING_EFFORTS: ReasoningEffort[] = ["default", "none", "low", "medium", "high"];

function effort(v: unknown, fallback: ReasoningEffort): ReasoningEffort {
	return REASONING_EFFORTS.includes(v as ReasoningEffort) ? (v as ReasoningEffort) : fallback;
}
function parallel(v: unknown, fallback: number): number {
	return Math.max(1, Math.min(8, Number(v ?? fallback) || fallback));
}

export interface SummarizerSettings {
	/** Model reference "<endpoint id>::<model>". */
	model: string;
	/** Vault path of a file with custom instructions; empty = built-in prompt. */
	promptPath: string;
	/** The paper text is cut off after this many characters. */
	maxChars: number;
	/** Status set on a paper after its summary was written; empty = leave unchanged. */
	statusAfter: string;
	temperature: number;
	/** Upper limit for the answer length in tokens; 0 = endpoint default. */
	maxTokens: number;
	reasoning: ReasoningEffort;
	/** Most papers summarized at the same time. */
	maxParallel: number;
}

export interface PaperManagerSettings {
	/** Notes carrying this tag are treated as papers. */
	paperTag: string;
	properties: PropertyMap;
	statuses: StatusOption[];
	/** Clicking the last status in the cycle clears the status before starting over. */
	cycleIncludesNoStatus: boolean;
	/** On opening a paper, move the cursor out of a leading callout so that it stays rendered. */
	keepLeadingCalloutRendered: boolean;
	/** Tags never shown as pills (e.g. the paper tag itself). */
	hiddenTags: string[];
	/** "mono": all tag pills in the accent color; "colored": one stable color per tag. */
	tagColors: "mono" | "colored";
	openMode: OpenMode;
	savedViews: SavedView[];
	/** Folders that are always listed as collections, even when empty. */
	pinnedCollections: string[];
	/** Notes in these folders (and their subfolders) are never papers, even with the paper tag. */
	ignoredFolders: string[];
	/** Papers in a folder with one of these names belong to the parent folder's collection. The first is used for new papers. */
	paperSubfolders: string[];
	import: ImportSettings;
	llm: {
		endpoints: LlmEndpoint[];
		/** Model for all LLM tasks other than summaries (extraction, tags, properties); empty = summarizer model. */
		taskModel: string;
		/** Most model requests at the same time (e.g. the parts of a long note). */
		maxParallel: number;
		/** Reasoning effort for these tasks (default: none, they need short, fast answers). */
		taskReasoning: ReasoningEffort;
	};
	summarizer: SummarizerSettings;
	bibtex: {
		/** Keep "<collection>/<collection>.bib" files up to date automatically. */
		autoExport: boolean;
		/** Pattern for generated citekeys: {auth} {Auth} {year} {title} {Title}. */
		citekeyPattern: string;
	};
	checklist: {
		/** Which tasks are tied to a paper: link at the start of the task text, anywhere in it, or none. */
		mode: "start" | "anywhere" | "off";
		/** Changing such a checkbox gives all other tasks linking to the same paper the same checkbox state. */
		syncCheckboxes: boolean;
		/** A status change made elsewhere (table, note bar, MCP) updates the checkboxes. */
		statusToCheckbox: boolean;
		/** Right-click on the checkbox (or the link) of such a task shows the paper statuses. */
		contextMenu: boolean;
		/** Color checkboxes and give them the status icon (for every task with a status's character). */
		styleCheckboxes: boolean;
	};
	search: {
		/** Model reference of an embedding model; empty = semantic search off. */
		embeddingModel: string;
		/** Model reference of a reranker (POST /rerank); empty = no reranking. */
		rerankModel: string;
		/** Embed new and changed papers automatically in the background. */
		autoIndex: boolean;
	};
	/** Authors, year and PDF link under the title of paper notes. */
	paperHeader: boolean;
	/** Action bar (status, rating, buttons) below the properties of paper notes. */
	noteBar: boolean;
	/** Collapse the properties block when a paper note opens. */
	collapseProperties: boolean;
	/** moment.js format for date properties in the paper table; empty = Obsidian's format. Sorting is unaffected. */
	dateFormat: string;
	/** Show paper statuses in the sidebar panels. */
	panelStatus: boolean;
	links: {
		/** Typing this opens the paper search that inserts [[note|Author et al. (year)]]. */
		trigger: string;
		/** What Enter inserts as display text; Shift+Enter asks. */
		insertAs: LinkFormat;
		/** Typing this opens the paper search that inserts a Pandoc citation [@citekey]. */
		citeTrigger: string;
	};
	export: {
		templates: ExportTemplate[];
	};
	pdf: {
		/** Show a popover with import / open buttons when hovering citations in PDFs. */
		citationHover: boolean;
	};
	mcp: {
		enabled: boolean;
		port: number;
		/** Secret name holding the bearer token clients must send; empty = no token. */
		tokenSecret: string;
	};
}

export function emptyFilter(): ViewFilter {
	return { tags: [], statuses: [], collection: "", search: "", sort: null };
}

export const DEFAULT_SETTINGS: PaperManagerSettings = {
	paperTag: "paper",
	properties: {
		title: "title",
		authors: "authors",
		date: "publication date, datePublished, date, year",
		pdf: "pdf",
		status: "status",
		rating: "rating",
		tags: "tags",
		paperId: "paper id, arxivId, arxiv, doi",
		url: "url",
	},
	statuses: [
		{ name: "pending", color: "var(--color-red)", char: " ", icon: "" },
		{ name: "summarized", color: "var(--color-yellow)", char: "/", icon: "file-text" },
		{ name: "done", color: "var(--color-green)", char: "x", icon: "check" },
		{ name: "deferred", color: "var(--color-blue)", char: ">", icon: "clock" },
		{ name: "irrelevant", color: "var(--text-faint)", char: "-", icon: "minus" },
	],
	cycleIncludesNoStatus: true,
	keepLeadingCalloutRendered: true,
	hiddenTags: ["paper"],
	tagColors: "colored",
	openMode: "tab",
	savedViews: [
		{
			name: "Inbox",
			icon: "inbox",
			filter: { ...emptyFilter(), statuses: ["pending"] },
		},
	],
	pinnedCollections: [],
	ignoredFolders: [],
	paperSubfolders: ["Papers"],
	import: {
		noteFolder: "",
		pdfFolder: "_PaperPDFs",
		pdfBesideNote: false,
		downloadPdf: true,
		mode: "ids",
		templatePath: "",
		fileName: "{{ title }}",
		openAlexKeySecret: "",
		semanticScholarKeySecret: "",
		crossrefTokenSecret: "",
		libraryProxy: "",
	},
	bibtex: { autoExport: false, citekeyPattern: "{auth}{year}" },
	llm: { endpoints: [], taskModel: "", maxParallel: 3, taskReasoning: "none" },
	checklist: {
		mode: "start",
		syncCheckboxes: true,
		statusToCheckbox: true,
		contextMenu: true,
		styleCheckboxes: true,
	},
	search: { embeddingModel: "", rerankModel: "", autoIndex: false },
	paperHeader: true,
	noteBar: true,
	collapseProperties: false,
	dateFormat: "YYYY-MM-DD",
	panelStatus: false,
	links: { trigger: "@@", insertAs: "shortcut", citeTrigger: "[@" },
	export: { templates: [] },
	pdf: { citationHover: true },
	mcp: { enabled: false, port: 27183, tokenSecret: "" },
	summarizer: {
		model: "",
		promptPath: "",
		maxChars: 150000,
		statusAfter: "summarized",
		temperature: 0.2,
		maxTokens: 0,
		reasoning: "default",
		maxParallel: 2,
	},
};

/**
 * Statuses with checkbox characters. Version 0.2 kept the characters in a separate checklist mapping;
 * they are moved onto the statuses here.
 */
function mergeStatuses(s: Partial<PaperManagerSettings>): StatusOption[] {
	if (!s.statuses) return DEFAULT_SETTINGS.statuses.map((x) => ({ ...x }));
	const mapping = ((s.checklist as { mapping?: ChecklistMapping[] } | undefined)?.mapping ?? []).filter((m) => m.status);
	const defaults = new Map(DEFAULT_SETTINGS.statuses.map((d) => [d.name, d]));
	return s.statuses.map((st) => ({
		name: st.name,
		color: st.color ?? "",
		char: st.char ?? mapping.find((m) => m.status === st.name)?.char ?? defaults.get(st.name)?.char ?? "",
		icon: st.icon ?? defaults.get(st.name)?.icon ?? "",
	}));
}

function legacyChecklist(old: Record<string, unknown> | undefined): Partial<PaperManagerSettings["checklist"]> {
	if (!old || "mode" in old) return {};
	return { mode: old.enabled === false ? "off" : "start" };
}

export function mergeSettings(stored: Partial<PaperManagerSettings> | null): PaperManagerSettings {
	const s = stored ?? {};
	const merged: PaperManagerSettings = {
		...DEFAULT_SETTINGS,
		...s,
		properties: { ...DEFAULT_SETTINGS.properties, ...(s.properties ?? {}) },
		statuses: mergeStatuses(s),
		hiddenTags: s.hiddenTags ?? [...DEFAULT_SETTINGS.hiddenTags],
		savedViews: (s.savedViews ?? DEFAULT_SETTINGS.savedViews).map((v) => ({
			...v,
			filter: { ...emptyFilter(), ...v.filter },
		})),
		pinnedCollections: (s.pinnedCollections ?? []).filter((p) => p && p !== "/"),
		ignoredFolders: (s.ignoredFolders ?? []).filter(Boolean),
		// Earlier builds had a single paperSubfolder name (empty = none).
		paperSubfolders:
			s.paperSubfolders ??
			("paperSubfolder" in s ? [String((s as { paperSubfolder?: string }).paperSubfolder ?? "")].filter(Boolean) : [...DEFAULT_SETTINGS.paperSubfolders]),
		import: {
			...DEFAULT_SETTINGS.import,
			...(s.import ?? {}),
			// The old default put the arXiv id or DOI after the title; titles alone read better.
			...(s.import?.fileName === "{{ title }} ({{ id }})" ? { fileName: "{{ title }}" } : {}),
		},
		bibtex: { ...DEFAULT_SETTINGS.bibtex, ...(s.bibtex ?? {}) },
		llm: {
			endpoints: (s.llm?.endpoints ?? []).map((e) => ({ ...e, models: e.models ?? [] })),
			taskModel: s.llm?.taskModel ?? "",
			maxParallel: parallel(s.llm?.maxParallel, 3),
			taskReasoning: effort(s.llm?.taskReasoning, "none"),
		},
		checklist: {
			...DEFAULT_SETTINGS.checklist,
			...(s.checklist ?? {}),
			// Settings from version 0.1 had "enabled" / "reverse" instead of mode / statusToCheckbox.
			...legacyChecklist(s.checklist),
		},
		links: { ...DEFAULT_SETTINGS.links, ...(s.links ?? {}) },
		search: { ...DEFAULT_SETTINGS.search, ...(s.search ?? {}) },
		export: { templates: (s.export?.templates ?? []).map((x) => ({ ...x })) },
		pdf: { ...DEFAULT_SETTINGS.pdf, ...(s.pdf ?? {}) },
		mcp: { ...DEFAULT_SETTINGS.mcp, ...(s.mcp ?? {}) },
		summarizer: {
			...DEFAULT_SETTINGS.summarizer,
			...(s.summarizer ?? {}),
			reasoning: effort(s.summarizer?.reasoning, "default"),
			maxParallel: parallel(s.summarizer?.maxParallel, 2),
		},
	};
	const checklist = merged.checklist as PaperManagerSettings["checklist"] & { enabled?: unknown; reverse?: unknown };
	delete checklist.enabled;
	delete checklist.reverse;
	delete (checklist as { mapping?: unknown }).mapping;
	return merged;
}
