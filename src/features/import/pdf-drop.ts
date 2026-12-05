/**
 * Drop zone for many PDFs at once: each dropped file is matched to a paper by the DOI or the title on
 * its first pages (or by its file name), then handed to that paper. Works any number of times, so the
 * user can keep downloading PDFs and dropping them in. Files that match no paper are listed and can be
 * assigned by hand.
 */
import { loadPdfJs, setIcon } from "obsidian";
import { normalizeTitle, titleSimilarity } from "./similarity";

export interface DropTarget {
	label: string;
	title: string;
	doi: string;
	arxivId: string;
	/** Whether the paper already has a PDF (dropping another one replaces it, with a warning). */
	hasPdf(): boolean;
	/** Stores the file for the paper; returns false if that failed. */
	assign(file: File, data: ArrayBuffer): Promise<boolean>;
}

interface PdfHead {
	/** Text of the first pages. */
	text: string;
	/** Title from the PDF's document information. */
	title: string;
}

function isPdf(data: ArrayBuffer): boolean {
	return new TextDecoder().decode(new Uint8Array(data.slice(0, 5))).startsWith("%PDF");
}

async function readHead(data: ArrayBuffer, pages = 2): Promise<PdfHead> {
	const pdfjs = await loadPdfJs();
	// pdf.js may take over the buffer, so it gets a copy.
	const doc = await pdfjs.getDocument({ data: new Uint8Array(data.slice(0)) }).promise;
	try {
		const parts: string[] = [];
		for (let n = 1; n <= Math.min(pages, doc.numPages); n++) {
			const content = await (await doc.getPage(n)).getTextContent();
			parts.push((content.items as { str?: string }[]).map((i) => i.str ?? "").join(" "));
		}
		let title = "";
		try {
			const info = (await doc.getMetadata())?.info as { Title?: string } | undefined;
			title = info?.Title ?? "";
		} catch {
			// no metadata
		}
		return { text: parts.join(" "), title };
	} finally {
		void doc.destroy();
	}
}

const compact = (s: string) => normalizeTitle(s).replace(/ /g, "");

/** Index of the best matching target, or -1 if none or if two papers match equally well. */
export function matchPdf(head: PdfHead, fileName: string, targets: DropTarget[]): number {
	const text = head.text.toLowerCase();
	const flat = compact(head.text);
	const name = fileName.replace(/\.pdf$/i, "");
	const scores = targets.map((t) => {
		let score = 0;
		const doi = t.doi.toLowerCase();
		if (doi && !doi.startsWith("10.48550/") && text.includes(doi)) score = Math.max(score, 4);
		const title = compact(t.title);
		if (title.length >= 12) {
			const at = flat.indexOf(title);
			// The title near the top of the first page is the paper itself; further down it may be a citation.
			if (at >= 0) score = Math.max(score, 3 - Math.min(1, at / 4000));
		}
		if (head.title && titleSimilarity(head.title, t.title) >= 0.9) score = Math.max(score, 2.5);
		if (titleSimilarity(name, t.title) >= 0.85) score = Math.max(score, 2);
		if (doi && compact(name).includes(compact(doi.split("/").slice(1).join("/")))) score = Math.max(score, 2);
		const arxiv = t.arxivId.replace(/v\d+$/, "");
		if (arxiv && (name.includes(arxiv) || text.slice(0, 3000).includes(`arxiv:${arxiv}`))) score = Math.max(score, 1.5);
		return score;
	});
	const best = Math.max(0, ...scores);
	if (best === 0) return -1;
	const winners = scores.filter((s) => Math.abs(s - best) < 0.01);
	return winners.length === 1 ? scores.indexOf(best) : -1;
}

export const DROP_HINT = "Drop downloaded PDFs here (matched to papers by title or DOI)";

export interface MultiDropZone {
	/** Replaces the zone's main text. */
	setText(text: string): void;
	/** Area inside the zone below the text (status line). */
	extra: HTMLElement;
	/** Row of buttons directly below the zone. */
	actions: HTMLElement;
}

interface Unmatched {
	file: File;
	data: ArrayBuffer;
}

/**
 * Adds the drop zone to el. targets() is read on every drop, so it can change between drops.
 * onChange runs after files were assigned.
 *
 * Results never pile up: the zone shows one line with the total ("3 PDFs attached"), and below the
 * buttons one notice line about the most recent drop (replaced PDFs, files that are not PDFs), plus one
 * row to assign files that matched no paper.
 */
export function multiPdfDropZone(el: HTMLElement, targets: () => DropTarget[], onChange: () => void): MultiDropZone {
	const wrap = el.createDiv("pm-multi-drop");
	const zone = wrap.createDiv("pm-pdf-dropzone pm-multi-drop-zone");
	const main = zone.createDiv("pm-multi-drop-main");
	setIcon(main.createSpan("pm-pdf-dropzone-icon"), "upload");
	const text = main.createSpan({ text: DROP_HINT });
	const extra = zone.createDiv("pm-multi-drop-extra");
	const result = zone.createDiv("pm-multi-drop-result");
	const actions = wrap.createDiv("pm-multi-drop-actions");
	const notice = wrap.createDiv("pm-multi-drop-notice");
	const assignRow = wrap.createDiv("pm-multi-drop-assign");

	/** Papers that got a PDF from this field (a replaced PDF counts once). */
	const attached = new Set<string>();
	const unmatched: Unmatched[] = [];

	const drawResult = () => {
		result.empty();
		if (!attached.size) return;
		setIcon(result.createSpan("pm-multi-drop-icon is-ok"), "check");
		result.createSpan({ text: `PDFs attached to ${attached.size} paper${attached.size === 1 ? "" : "s"}` });
	};
	/** One line about the latest drop; replaced by the next drop. */
	const drawNotice = (warnings: string[]) => {
		notice.empty();
		if (!warnings.length) return;
		setIcon(notice.createSpan("pm-multi-drop-icon"), "alert-triangle");
		notice.createSpan({ text: warnings.join(" · ") });
	};
	/** One row to attach files that matched no paper; shows the first such file, with the count. */
	const drawAssign = () => {
		assignRow.empty();
		const next = unmatched[0];
		if (!next) return;
		const label = assignRow.createSpan({ cls: "pm-multi-drop-assign-label" });
		label.setText(unmatched.length > 1 ? `${unmatched.length} files matched no paper. ${next.file.name}:` : `${next.file.name} matched no paper:`);
		const select = assignRow.createEl("select", { cls: "dropdown" });
		select.createEl("option", { text: "attach to…", value: "" });
		const list = targets();
		list.forEach((t, i) => select.createEl("option", { text: `${t.label}${t.hasPdf() ? " (has a PDF)" : ""}`, value: String(i) }));
		const skip = assignRow.createEl("button", { text: "Skip" });
		skip.addEventListener("click", () => {
			unmatched.shift();
			drawAssign();
		});
		select.addEventListener("change", async () => {
			const target = list[Number(select.value)];
			if (!select.value || !target) return;
			const replaced = await give(target, next.file, next.data);
			if (replaced === null) return;
			unmatched.shift();
			drawNotice(replaced ? [`${next.file.name} replaced the PDF of "${target.label}"`] : []);
			drawResult();
			drawAssign();
			onChange();
		});
	};

	/** Attaches the file; returns whether it replaced an existing PDF, or null if it failed. */
	const give = async (target: DropTarget, file: File, data: ArrayBuffer): Promise<boolean | null> => {
		const replaced = target.hasPdf();
		if (!(await target.assign(file, data))) return null;
		attached.add(target.title + "\u0000" + target.label);
		return replaced;
	};

	const handle = async (files: File[]) => {
		zone.addClass("is-busy");
		const replacedNames: string[] = [];
		const notPdf: string[] = [];
		const failed: string[] = [];
		let changed = false;
		try {
			for (const file of files) {
				const data = await file.arrayBuffer();
				if (!isPdf(data)) {
					notPdf.push(file.name);
					continue;
				}
				const list = targets();
				let head: PdfHead = { text: "", title: "" };
				try {
					head = await readHead(data);
				} catch (e) {
					console.debug("Paper Manager++: could not read the dropped PDF", e);
				}
				const index = matchPdf(head, file.name, list);
				if (index < 0) {
					unmatched.push({ file, data });
					continue;
				}
				const replaced = await give(list[index], file, data);
				if (replaced === null) failed.push(file.name);
				else {
					changed = true;
					if (replaced) replacedNames.push(`"${list[index].label}"`);
				}
			}
		} finally {
			zone.removeClass("is-busy");
			const warnings = [
				replacedNames.length ? `Replaced the existing PDF of ${replacedNames.join(", ")}` : "",
				notPdf.length ? `Not a PDF: ${notPdf.join(", ")}` : "",
				failed.length ? `Could not attach: ${failed.join(", ")}` : "",
			].filter(Boolean);
			drawNotice(warnings);
			drawResult();
			drawAssign();
			if (changed) onChange();
		}
	};

	zone.addEventListener("click", (evt) => {
		if ((evt.target as HTMLElement).closest("a, button")) return;
		const input = createEl("input", { type: "file", attr: { accept: "application/pdf,.pdf", multiple: "" } });
		input.addEventListener("change", () => void handle(Array.from(input.files ?? [])));
		input.click();
	});
	zone.addEventListener("dragover", (evt) => {
		if (!evt.dataTransfer?.types.includes("Files")) return;
		evt.preventDefault();
		evt.dataTransfer.dropEffect = "copy";
		zone.addClass("is-over");
	});
	zone.addEventListener("dragleave", () => zone.removeClass("is-over"));
	zone.addEventListener("drop", (evt) => {
		evt.preventDefault();
		evt.stopPropagation();
		zone.removeClass("is-over");
		void handle(Array.from(evt.dataTransfer?.files ?? []));
	});
	return { setText: (t) => text.setText(t), extra, actions };
}
