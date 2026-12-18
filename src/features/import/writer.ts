/**
 * Step 3: creates the paper note from a Liquid template and downloads the PDF.
 *
 * Template variables: title, authors (list), date, year, abstract, url, pdfUrl, pdfLink ("[[path]]"
 * or empty), arxivId, doi, id (arXiv id or DOI), venue, comments, provider, alias ("Friel et al.
 * (2024)"), citekey, bibtex (one line), titleImage (first figure of the arXiv HTML version, only
 * fetched when the template uses it), dateImported.
 */
import { editFrontmatter } from "../../core/frontmatter";
import { App, TFile, normalizePath } from "obsidian";
import { Liquid } from "liquidjs";
import { freePdfPath, pdfFolderFor } from "../../core/pdf-storage";
import { getBinary, getText } from "../../core/http";
import type { PaperManagerSettings } from "../../core/settings";
import { citekeyFromPattern, toBibtex } from "../bibtex/bibtex";
import type { ImportOptions, LocalPdf, PaperMetadata } from "./types";

export const DEFAULT_TEMPLATE = `---
title: {{ title | json }}
authors:
{%- for a in authors %}
  - "[[{{ a }}]]"
{%- endfor %}
date: {{ date }}
{%- if arxivId != "" %}
arxivId: {{ arxivId }}
{%- endif %}
{%- if doi != "" %}
doi: {{ doi }}
{%- endif %}
url: {{ url }}
pdf: {{ pdfLink | json }}
venue: {{ venue | json }}
abstract: {{ abstract | json }}
dateImported: {{ dateImported }}
provider: {{ provider }}
aliases:
  - {{ alias | json }}
status: {{ status | json }}
rating: 0
tags:
  - {{ paperTag }}
---
`;

// jsTruthy: empty strings are falsy, so `{% if doi %}` skips papers without a DOI.
const engine = new Liquid({ strictVariables: false, strictFilters: false, jsTruthy: true });

function localTimestamp(date: Date): string {
	const pad = (n: number) => String(n).padStart(2, "0");
	return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

function lastName(author: string): string {
	const parts = author.trim().split(/\s+/);
	return parts[parts.length - 1] ?? "";
}

/** Makes a string safe as a file name on all platforms and inside wikilinks. */
export function sanitizeFileName(name: string): string {
	return name
		.replace(/[\\/]/g, " ")
		.replace(/[:*?"<>|#^[\]]/g, "")
		.replace(/\(\s*\)/g, "")
		.replace(/\s+/g, " ")
		.trim()
		.replace(/\.+$/, "")
		.slice(0, 180)
		.trim();
}

async function ensureFolder(app: App, folder: string): Promise<void> {
	if (!folder || folder === "/") return;
	if (!app.vault.getAbstractFileByPath(folder)) await app.vault.createFolder(folder);
}

/** First figure of the paper's HTML version on arXiv, or "". */
async function arxivTitleImage(arxivId: string): Promise<string> {
	try {
		const base = `https://arxiv.org/html/${arxivId}`;
		const html = await getText(base);
		// First real figure: skip inline data: icons and anything that is not an image file.
		for (const m of html.matchAll(/<img[^>]+src="([^"]+)"/gi)) {
			if (!m[1].startsWith("data:") && /\.(png|jpe?g|gif|svg|webp)(\?|$)/i.test(m[1])) {
				// Image paths are relative to the page URL (https://arxiv.org/html/<id>, no trailing slash).
				const url = new URL(m[1], base).href;
				// Only the paper's own images, not site chrome such as the arXiv logo.
				if (url.startsWith("https://arxiv.org/html/")) return url;
			}
		}
		return "";
	} catch {
		return ""; // many papers have no HTML version
	}
}

export interface WriteResult {
	file: TFile;
	created: boolean;
	message: string;
	/** Set when no PDF was saved but the paper has a page where the user can get it. */
	pdfPage?: string;
	/** The actual file is available before Obsidian indexes the new note's link. */
	pdf?: TFile;
	downloadAttempted?: boolean;
}

export class PaperWriter {
	constructor(
		private app: App,
		private settings: PaperManagerSettings,
	) {}

	private async template(): Promise<string> {
		const path = this.settings.import.templatePath.trim();
		if (!path) return DEFAULT_TEMPLATE;
		const file = this.app.vault.getAbstractFileByPath(normalizePath(path));
		if (!(file instanceof TFile)) throw new Error(`Template not found: ${path}`);
		return this.app.vault.cachedRead(file);
	}

	async write(
		meta: PaperMetadata,
		options: ImportOptions,
		progress: (message: string) => void,
		localPdf?: LocalPdf,
		/** Written as the pdfSource property when the PDF was saved, e.g. "arXiv 2306.01234". */
		pdfSource?: string,
	): Promise<WriteResult> {
		const template = await this.template();
		const year = /\d{4}/.exec(meta.date)?.[0] ?? "";
		const bibInput = { ...meta, year };
		const vars: Record<string, unknown> = {
			...meta,
			year,
			id: meta.arxivId || meta.doi,
			alias:
				meta.authors.length > 0
					? `${lastName(meta.authors[0])}${meta.authors.length > 1 ? " et al." : ""}${year ? ` (${year})` : ""}`
					: meta.title,
			citekey: citekeyFromPattern(bibInput, this.settings.bibtex.citekeyPattern),
			bibtex: toBibtex(bibInput, citekeyFromPattern(bibInput, this.settings.bibtex.citekeyPattern)),
			dateImported: localTimestamp(new Date()),
			status: this.settings.statuses[0]?.name ?? "",
			paperTag: this.settings.paperTag,
			pdfLink: "",
			titleImage: "",
		};

		const rendered: unknown = await engine.parseAndRender(this.settings.import.fileName || "{{ title }}", vars);
		const name = sanitizeFileName(String(rendered)) || sanitizeFileName(meta.title) || "Untitled paper";
		const notePath = normalizePath(`${options.noteFolder}/${name}.md`);
		const existing = this.app.vault.getAbstractFileByPath(notePath);
		if (existing instanceof TFile) {
			return { file: existing, created: false, message: "a note with this name already exists" };
		}

		const notes: string[] = [];
		const folder = pdfFolderFor(this.settings.import, options.noteFolder);
		const isPdf = (data: ArrayBuffer) =>
			new TextDecoder().decode(new Uint8Array(data.slice(0, 5))).startsWith("%PDF");
		let pdf: TFile | undefined;
		const savePdf = async (data: ArrayBuffer) => {
			await ensureFolder(this.app, folder);
			const pdfPath = freePdfPath(this.app, folder, name);
			pdf = await this.app.vault.createBinary(pdfPath, data);
			vars.pdfLink = `[[${pdfPath}]]`;
		};
		try {
			if (localPdf) {
				// A file the user provided always wins and is stored even if downloads are off.
				if (!isPdf(localPdf.data)) throw new Error(`"${localPdf.name}" is not a PDF`);
				await savePdf(localPdf.data);
			} else if (options.downloadPdf) {
				if (!meta.pdfUrl) {
					notes.push("no openly accessible PDF for automatic download (paywall, login or bot check)");
				} else {
					progress("downloading PDF…");
					const data = await getBinary(meta.pdfUrl);
					if (!isPdf(data)) throw new Error("the server did not return a PDF");
					await savePdf(data);
				}
			}
		} catch (e) {
			notes.push(`PDF not saved (${e instanceof Error ? e.message : String(e)})`);
		}

		if (meta.arxivId && template.includes("titleImage")) {
			progress("looking for a title image…");
			vars.titleImage = await arxivTitleImage(meta.arxivId);
		}

		progress("creating note…");
		const content = String(await engine.parseAndRender(template, vars));
		await ensureFolder(this.app, options.noteFolder);
		const file = await this.app.vault.create(notePath, content);
		if (pdfSource && vars.pdfLink) {
			await editFrontmatter(this.app, file, (fm: Record<string, unknown>) => {
				fm.pdfSource = pdfSource;
			});
		}
		const pdfPage = !vars.pdfLink ? meta.url || (meta.doi ? `https://doi.org/${meta.doi}` : "") || meta.pdfUrl : "";
		return { file, created: true, message: notes.join("; "), pdf, downloadAttempted: !localPdf && options.downloadPdf, pdfPage: pdfPage || undefined };
	}
}
