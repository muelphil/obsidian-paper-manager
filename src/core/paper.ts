/** Paper model: reads a paper's fields from note frontmatter through the configurable property map. */
import { App, TFile } from "obsidian";
import type { PaperManagerSettings } from "./settings";

export interface Paper {
	file: TFile;
	title: string;
	authors: string[];
	year: string;
	/** Link text of the pdf property (without brackets), or null. */
	pdfLink: string | null;
	status: string;
	rating: number;
	/** Tags without leading '#'. */
	tags: string[];
	paperId: string;
	url: string;
}

type Frontmatter = Record<string, unknown>;

/** Splits a property spec ("a, b, c") into candidate keys. */
export function propKeys(spec: string): string[] {
	return spec
		.split(",")
		.map((k) => k.trim())
		.filter(Boolean);
}

/** String(value) for a frontmatter value, spelled out so objects are converted deliberately. */
export function toText(value: unknown): string {
	if (typeof value === "string") return value;
	if (value === null || value === undefined || typeof value === "number" || typeof value === "boolean" || typeof value === "bigint") return String(value);
	if (Array.isArray(value)) return value.map((v: unknown) => (v === null || v === undefined ? "" : toText(v))).join(",");
	if (value instanceof Date) return value.toString();
	return Object.prototype.toString.call(value);
}

export function readProp(fm: Frontmatter | undefined, spec: string): unknown {
	if (!fm) return undefined;
	for (const key of propKeys(spec)) {
		const value = fm[key];
		if (value !== undefined && value !== null && value !== "") return value;
	}
	return undefined;
}

/** The key to write to: an existing candidate if present, otherwise the first candidate. */
export function writeKey(fm: Frontmatter, spec: string): string {
	const keys = propKeys(spec);
	return keys.find((k) => k in fm) ?? keys[0];
}

/** "[[Folder/Name|Alias]]" -> { path: "Folder/Name", display: "Alias" }; plain text passes through. */
export function parseWikilink(text: string): { path: string; display: string } {
	const m = /^\s*!?\[\[([^\]]+)\]\]\s*$/.exec(text);
	if (!m) return { path: text.trim(), display: text.trim() };
	const [target, alias] = m[1].split("|");
	const path = target.split("#")[0].trim();
	return { path, display: (alias ?? path.split("/").pop() ?? path).trim() };
}

function toList(value: unknown): string[] {
	if (Array.isArray(value)) return value.map((v) => String(v)).filter(Boolean);
	if (typeof value === "string") {
		return value
			.split(value.includes(";") ? ";" : ",")
			.map((v) => v.trim())
			.filter(Boolean);
	}
	return [];
}

export function normalizeTag(tag: string): string {
	return tag.trim().replace(/^#+/, "");
}

function frontmatterOf(app: App, file: TFile): Frontmatter | undefined {
	return app.metadataCache.getFileCache(file)?.frontmatter;
}

/** True if the path lies in one of the ignored folders. */
export function inIgnoredFolder(path: string, settings: PaperManagerSettings): boolean {
	return settings.ignoredFolders.some((f) => path === f || path.startsWith(f.replace(/\/+$/, "") + "/"));
}

export function isPaper(app: App, file: TFile, settings: PaperManagerSettings): boolean {
	if (file.extension !== "md") return false;
	if (inIgnoredFolder(file.path, settings)) return false;
	const fm = frontmatterOf(app, file);
	if (!fm) return false;
	const wanted = normalizeTag(settings.paperTag).toLowerCase();
	return toList(readProp(fm, settings.properties.tags)).some(
		(t) => normalizeTag(t).toLowerCase() === wanted,
	);
}

export function readPaper(app: App, file: TFile, settings: PaperManagerSettings): Paper {
	const fm = frontmatterOf(app, file);
	const p = settings.properties;

	const dateRaw = readProp(fm, p.date);
	const year = dateRaw === undefined ? "" : (/\d{4}/.exec(toText(dateRaw))?.[0] ?? "");

	const pdfRaw = readProp(fm, p.pdf);
	const pdfLink = typeof pdfRaw === "string" && pdfRaw.trim() ? parseWikilink(pdfRaw).path : null;

	const rating = Number(readProp(fm, p.rating));
	const title = readProp(fm, p.title);

	return {
		file,
		title: title === undefined ? file.basename : toText(title),
		authors: toList(readProp(fm, p.authors)).map((a) => parseWikilink(a).display),
		year,
		pdfLink,
		status: toText(readProp(fm, p.status) ?? ""),
		rating: Number.isFinite(rating) ? Math.max(0, Math.min(5, Math.round(rating))) : 0,
		tags: toList(readProp(fm, p.tags)).map(normalizeTag).filter(Boolean),
		paperId: toText(readProp(fm, p.paperId) ?? ""),
		url: toText(readProp(fm, p.url) ?? ""),
	};
}

export function lastName(author: string): string {
	const parts = author.trim().split(/\s+/);
	return parts[parts.length - 1] ?? "";
}

/** "Friel et al. (2024)" */
export function shortcut(paper: Paper): string {
	if (paper.authors.length === 0) return paper.year ? `(${paper.year})` : "";
	const name = lastName(paper.authors[0]) + (paper.authors.length > 1 ? " et al." : "");
	return paper.year ? `${name} (${paper.year})` : name;
}

/** Tags shown to the user: without the hidden ones (e.g. the paper tag itself). */
export function visibleTags(paper: Paper, settings: PaperManagerSettings): string[] {
	const hidden = new Set(settings.hiddenTags.map((t) => normalizeTag(t).toLowerCase()));
	return paper.tags.filter((t) => !hidden.has(t.toLowerCase()));
}

export function resolvePdf(app: App, paper: Paper): TFile | null {
	if (!paper.pdfLink) return null;
	const file = app.metadataCache.getFirstLinkpathDest(paper.pdfLink, paper.file.path)
		?? app.vault.getFileByPath(paper.pdfLink);
	return file?.extension.toLowerCase() === "pdf" ? file : null;
}
