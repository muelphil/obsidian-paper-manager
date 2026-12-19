/** Shared types of the import feature. */
import type { TFile } from "obsidian";

/** Metadata of a paper as delivered by a source. Missing values are empty strings. */
export interface PaperMetadata {
	title: string;
	authors: string[];
	/** ISO date, "YYYY-MM-DD" or "YYYY-MM-DDTHH:mm"; may be only "YYYY". */
	date: string;
	abstract: string;
	/** Landing page. */
	url: string;
	pdfUrl: string;
	/** With version suffix if known, e.g. 2407.11005v2. */
	arxivId: string;
	doi: string;
	venue: string;
	comments: string;
	/** Id of the source that delivered the data (e.g. "arxiv"). */
	provider: string;
}

export function emptyMetadata(provider: string): PaperMetadata {
	return {
		title: "",
		authors: [],
		date: "",
		abstract: "",
		url: "",
		pdfUrl: "",
		arxivId: "",
		doi: "",
		venue: "",
		comments: "",
		provider,
	};
}

/** A reference found in the input text. */
export interface FoundReference {
	sourceId: string;
	/** Identifier in the source's own format. */
	id: string;
	/** The text that matched (a link or an id), used for the link -> file mapping. */
	original: string;
	index: number;
}

/**
 * A venue/platform papers can be imported from. To support a new platform, implement this
 * interface and add it to the list in sources/index.ts.
 */
export interface PaperSource {
	id: string;
	name: string;
	/** Finds this source's links and identifiers in free text. */
	extract(text: string): FoundReference[];
	/** Fetches metadata for the ids; ids that cannot be resolved are missing from the result. */
	fetch(ids: string[]): Promise<Map<string, PaperMetadata>>;
	/** Optional title search, best matches first. */
	searchTitle?(title: string): Promise<PaperMetadata[]>;
}

export type CandidateState = "new" | "exists" | "uncertain" | "notfound" | "error";

/** One unlinked mention in the source snapshot. */
export interface Occurrence {
	line: number;
	offset: number;
	text: string;
}

/** One row of the preview table (step 2). */
export interface Candidate {
	/** What the user provided: a link, an id or a title. */
	input: string;
	meta: PaperMetadata | null;
	state: CandidateState;
	/** Title similarity (0..1) for title searches. */
	similarity?: number;
	existing?: TFile;
	message: string;
	selected: boolean;
	/** Text in a source note that gets linked to the paper's note after the import. */
	anchor?: string;
	occurrences?: Occurrence[];
	/** A PDF the user dropped onto the row; used instead of downloading one. */
	localPdf?: LocalPdf;
	/** The user chose the arXiv preprint's PDF because the published one is not openly available. */
	useArxiv?: boolean;
}

export interface LocalPdf {
	name: string;
	data: ArrayBuffer;
}

export interface ImportOptions {
	noteFolder: string;
	downloadPdf: boolean;
}

export interface ImportResult {
	input: string;
	anchor?: string;
	occurrences?: Occurrence[];
	file: TFile;
	created: boolean;
}

/**
 * The arXiv PDF may be used automatically only for papers that are just preprints (no DOI, or an arXiv
 * DOI). Published papers get their published PDF; the arXiv version is offered in the import dialog.
 */
export function arxivPdfAllowed(meta: PaperMetadata): boolean {
	return !!meta.arxivId && (!meta.doi || /^10\.48550\//i.test(meta.doi));
}

/** Drops an arXiv PDF link from a published paper (see arxivPdfAllowed). */
export function publishedPdfOnly(meta: PaperMetadata): void {
	if (/arxiv\.org\//i.test(meta.pdfUrl) && meta.doi && !/^10\.48550\//i.test(meta.doi)) meta.pdfUrl = "";
}
