/**
 * BibTeX for papers in the vault: one entry per paper note, clipboard copy, and one .bib file per
 * collection. Entry source: the note's `bibtex` property if it holds an entry (e.g. written by the
 * import template), otherwise generated from the note's properties.
 */
import { App, Notice, TFile, normalizePath } from "obsidian";
import { collectionName, collectionOf, listCollections } from "../../core/collections";
import { isPaper, readPaper } from "../../core/paper";
import type { PaperManagerSettings } from "../../core/settings";
import { citekeyFromPattern, toBibtex } from "./bibtex";

const ARXIV_ID = /^(\d{4}\.\d{4,5}|[a-z-]+(\.[A-Z]{2})?\/\d{7})(v\d+)?$/i;

function bibInput(app: App, settings: PaperManagerSettings, file: TFile) {
	const fm = (app.metadataCache.getFileCache(file)?.frontmatter ?? {}) as Record<string, unknown>;
	const paper = readPaper(app, file, settings);
	const str = (value: unknown) => (typeof value === "string" || typeof value === "number" ? String(value).trim() : "");
	const ids = [paper.paperId, str(fm.arxivId), str(fm.doi)];
	const arxivFromUrl = /arxiv\.org\/(?:abs|pdf)\/([^\s?#]+?)(?:\.pdf)?$/i.exec(paper.url)?.[1] ?? "";
	return {
		fm,
		input: {
			title: paper.title,
			authors: paper.authors,
			year: paper.year,
			arxivId: ids.find((id) => ARXIV_ID.test(id)) ?? arxivFromUrl,
			doi: ids.find((id) => /^10\.\d{4,9}\//.test(id)) ?? "",
			venue: str(fm.venue),
			url: paper.url,
		},
	};
}

/**
 * Citekeys of all papers: a key the user set in the note's `citekey` property is kept as is; all others
 * are generated from the pattern (settings.bibtex.citekeyPattern), with a/b/c… appended when several
 * papers would get the same key (in path order, so keys are stable).
 */
export function allCitekeys(app: App, settings: PaperManagerSettings): Map<string, string> {
	const files = app.vault
		.getMarkdownFiles()
		.filter((f) => isPaper(app, f, settings))
		.sort((a, b) => a.path.localeCompare(b.path));
	const keys = new Map<string, string>();
	const taken = new Set<string>();
	const generated: [TFile, string][] = [];
	for (const file of files) {
		const { fm, input } = bibInput(app, settings, file);
		const own = typeof fm.citekey === "string" ? fm.citekey.trim() : "";
		if (own) {
			keys.set(file.path, own);
			taken.add(own);
		} else {
			generated.push([file, citekeyFromPattern(input, settings.bibtex.citekeyPattern)]);
		}
	}
	const counts = new Map<string, number>();
	for (const [, base] of generated) counts.set(base, (counts.get(base) ?? 0) + 1);
	const used = new Map<string, number>();
	for (const [file, base] of generated) {
		let key = base;
		if ((counts.get(base) ?? 0) > 1 || taken.has(base)) {
			let n = used.get(base) ?? 0;
			do key = base + String.fromCharCode(97 + n++);
			while (taken.has(key));
			used.set(base, n);
		}
		taken.add(key);
		keys.set(file.path, key);
	}
	return keys;
}

export function citekeyForFile(app: App, settings: PaperManagerSettings, file: TFile, keys = allCitekeys(app, settings)): string {
	return keys.get(file.path) ?? citekeyFromPattern(bibInput(app, settings, file).input, settings.bibtex.citekeyPattern);
}

/**
 * The BibTeX entry of a paper note: its `bibtex` property if that holds an entry, otherwise generated
 * from its properties. Either way the entry gets the paper's citekey (see allCitekeys).
 */
export function bibtexForFile(app: App, settings: PaperManagerSettings, file: TFile, keys?: Map<string, string>): string {
	const { fm, input } = bibInput(app, settings, file);
	const key = citekeyForFile(app, settings, file, keys);
	const stored = typeof fm.bibtex === "string" ? fm.bibtex.trim() : "";
	if (stored.startsWith("@")) return stored.replace(/^(@\w+\s*\{)\s*[^,]*,/, `$1${key},`);
	return toBibtex(input, key);
}
export async function copyBibtex(app: App, settings: PaperManagerSettings, files: TFile[]): Promise<void> {
	if (files.length === 0) return;
	const keys = allCitekeys(app, settings);
	const text = files.map((f) => bibtexForFile(app, settings, f, keys)).join("\n\n");
	try {
		await navigator.clipboard.writeText(text);
		new Notice(files.length === 1 ? "BibTeX entry copied." : `${files.length} BibTeX entries copied.`);
	} catch (e) {
		console.error("Paper Manager++: clipboard write failed", e);
		new Notice("Could not write to the clipboard.");
	}
}

/** Path of a collection's .bib file: "<collection>/<collection name>.bib". */
export function bibPath(collection: string): string {
	if (collection === "/" || collection === "") return "Papers.bib";
	return normalizePath(`${collection}/${collectionName(collection)}.bib`);
}

/**
 * Writes one .bib file per collection with the papers directly inside that folder.
 * Files are only rewritten when their content changed. Returns the paths written.
 */
export async function writeCollectionBibFiles(app: App, settings: PaperManagerSettings): Promise<string[]> {
	const byFolder = new Map<string, TFile[]>();
	for (const file of app.vault.getMarkdownFiles()) {
		if (!file.parent || !isPaper(app, file, settings)) continue;
		const collection = collectionOf(file, settings);
		const list = byFolder.get(collection) ?? [];
		list.push(file);
		byFolder.set(collection, list);
	}
	const written: string[] = [];
	const keys = allCitekeys(app, settings);
	for (const collection of listCollections(app, settings)) {
		const files = (byFolder.get(collection) ?? []).sort((a, b) => a.path.localeCompare(b.path));
		const path = bibPath(collection);
		const exists = await app.vault.adapter.exists(path);
		if (files.length === 0 && !exists) continue; // do not create empty files for empty collections
		const content =
			`% Generated by Paper Manager++ from the paper notes in "${collection}". Changes made here are overwritten.\n\n` +
			files.map((f) => bibtexForFile(app, settings, f, keys)).join("\n\n") +
			"\n";
		if (exists && (await app.vault.adapter.read(path)) === content) continue;
		await app.vault.adapter.write(path, content);
		written.push(path);
	}
	return written;
}
