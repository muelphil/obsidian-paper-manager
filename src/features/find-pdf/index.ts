/**
 * "Find PDF & complete metadata" for papers already in the vault: looks each paper up (arXiv id,
 * DOI, else its title), downloads an open PDF if the note has none, and fills properties that are
 * empty (abstract, date, venue, arXiv id, DOI, url). Existing values are never changed.
 */
import { editFrontmatter } from "../../core/frontmatter";
import { MarkdownView, Notice, TFile, normalizePath } from "obsidian";
import { attachPdf } from "../../core/attach-pdf";
import { getBinary } from "../../core/http";
import { JobModal } from "../../core/job-modal";
import { Job } from "../../core/jobs";
import { isPaper, propKeys, readPaper, resolvePdf, writeKey } from "../../core/paper";
import type PaperManagerPlugin from "../../main";
import { extractReferences } from "../import/parse";
import { LibraryIndex, resolveReferences, resolveTitles } from "../import/resolve";
import { arxivBase } from "../import/similarity";
import { applyApiKeys } from "../import/sources/keys";
import { publishedPdfOnly, type PaperMetadata } from "../import/types";
import { sanitizeFileName } from "../import/writer";

const ARXIV_ID = /^(\d{4}\.\d{4,5}|[a-z-]+(\.[A-Z]{2})?\/\d{7})(v\d+)?$/i;

async function lookup(plugin: PaperManagerPlugin, file: TFile): Promise<PaperMetadata | null> {
	const { app, settings } = plugin;
	const paper = readPaper(app, file, settings);
	const fm = app.metadataCache.getFileCache(file)?.frontmatter ?? {};
	const ids = [paper.paperId, String(fm.arxivId ?? ""), String(fm.doi ?? "")].map((s) => s.trim());
	const arxiv = ids.find((i) => ARXIV_ID.test(i));
	const doi = ids.find((i) => /^10\.\d{4,9}\//.test(i) && !/^10\.48550\//.test(i));
	// A fresh index without this paper, so it is not reported as "already in the vault".
	const index = new LibraryIndex(app, { ...settings, paperTag: "\u0000none" });
	const none = () => undefined;
	// The published version first: its PDF is preferred over the arXiv preprint.
	const text = doi ? `doi:${doi}` : arxiv ? `arXiv:${arxiv}` : paper.url;
	const refs = text ? extractReferences(text) : [];
	if (refs.length > 0) {
		const [c] = await resolveReferences([refs[0]], index, none);
		if (c?.meta) {
			// Found through the arXiv id of a published paper: never store the preprint's PDF on its own.
			if (doi && !c.meta.doi) c.meta.doi = doi;
			publishedPdfOnly(c.meta);
			return c.meta;
		}
	}
	const [c] = await resolveTitles([paper.title], index, none);
	return c?.meta && (c.similarity ?? 0) >= 0.85 ? c.meta : null;
}

export function findPdfs(plugin: PaperManagerPlugin, files: TFile[]): void {
	const { app, settings } = plugin;
	if (files.length === 0) return;
	if (plugin.jobs.running) {
		new Notice("Another job is still running. Click its status bar entry to see it.");
		return;
	}
	applyApiKeys(app, settings);
	const job = new Job("Find PDFs & metadata", files.map((f) => readPaper(app, f, settings).title), async (i, running) => {
		const file = files[i];
		const paper = readPaper(app, file, settings);
		running.progress(i, "looking up…");
		const meta = await lookup(plugin, file);
		if (!meta) return { state: "skipped", message: "not found online" };
		const done: string[] = [];

		if (!resolvePdf(app, paper) && meta.pdfUrl) {
			running.progress(i, "downloading PDF…");
			try {
				const name = sanitizeFileName(`${meta.title} (${meta.arxivId || meta.doi || paper.year})`) || file.basename;
				const folder = settings.import.pdfFolder;
				const path = normalizePath(`${folder}/${name}.pdf`);
				if (!app.vault.getAbstractFileByPath(path)) {
					const data = await getBinary(meta.pdfUrl);
					if (!new TextDecoder().decode(new Uint8Array(data.slice(0, 5))).startsWith("%PDF")) throw new Error("not a PDF");
					if (folder && !app.vault.getAbstractFileByPath(folder)) await app.vault.createFolder(folder);
					await app.vault.createBinary(path, data);
				}
				await editFrontmatter(app, file, (fm: Record<string, unknown>) => {
					fm[writeKey(fm, settings.properties.pdf)] = `[[${path}]]`;
				});
				done.push("PDF");
			} catch (e) {
				done.push(`PDF failed (${e instanceof Error ? e.message : String(e)})`);
			}
		} else if (!resolvePdf(app, paper)) {
			done.push("no open PDF");
		}

		const filled: string[] = [];
		await editFrontmatter(app, file, (fm: Record<string, unknown>) => {
			const empty = (spec: string) => propKeys(spec).every((k) => fm[k] === undefined || fm[k] === null || fm[k] === "");
			const fill = (spec: string, value: string, label: string) => {
				if (value && empty(spec)) {
					fm[writeKey(fm, spec)] = value;
					filled.push(label);
				}
			};
			fill("abstract", meta.abstract, "abstract");
			fill(settings.properties.date, meta.date, "date");
			fill("venue", meta.venue, "venue");
			fill(settings.properties.url, meta.url, "url");
			if (meta.doi && (fm.doi === undefined || fm.doi === "")) {
				fm.doi = meta.doi;
				filled.push("doi");
			}
			const hasArxiv = Object.values(fm).some((v) => typeof v === "string" && ARXIV_ID.test(v.trim()) && arxivBase(v) === arxivBase(meta.arxivId));
			if (meta.arxivId && !hasArxiv && (fm.arxivId === undefined || fm.arxivId === "")) {
				fm.arxivId = meta.arxivId;
				filled.push("arxivId");
			}
		});
		if (filled.length) done.push(`filled ${filled.join(", ")}`);
		return { state: done.length ? "done" : "skipped", message: done.join("; ") || "nothing missing" };
	});
	job.reopen = () => new JobModal(app, job, () => plugin.jobs.dismiss()).open();
	plugin.jobs.start(job);
	new Notice(`Looking up ${files.length} paper${files.length === 1 ? "" : "s"}. Progress is in the status bar.`);
}

export function registerFindPdf(plugin: PaperManagerPlugin): void {
	plugin.addCommand({
		id: "find-pdf",
		name: "Find PDF and complete metadata of the current paper",
		checkCallback: (checking) => {
			const file = plugin.app.workspace.getActiveViewOfType(MarkdownView)?.file;
			if (!file || !isPaper(plugin.app, file, plugin.settings)) return false;
			if (!checking) findPdfs(plugin, [file]);
			return true;
		},
	});
	// A PDF file dropped into a paper note becomes the paper's PDF (instead of an embedded attachment).
	plugin.registerEvent(
		plugin.app.workspace.on("editor-drop", (evt, _editor, info) => {
			if (evt.defaultPrevented) return;
			const file = info.file;
			const files = Array.from(evt.dataTransfer?.files ?? []);
			if (!file || files.length !== 1 || !/\.pdf$/i.test(files[0].name)) return;
			if (!isPaper(plugin.app, file, plugin.settings)) return;
			evt.preventDefault();
			void attachPdf(plugin.app, plugin.settings, file, files[0]);
		}),
	);
}
