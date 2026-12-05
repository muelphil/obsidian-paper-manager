/** Typed access to the pdf.js build that ships with Obsidian (only the parts this plugin uses). */
import { loadPdfJs } from "obsidian";

export interface PdfJsDocument {
	numPages: number;
	getPage(pageNumber: number): Promise<{ getTextContent(): Promise<{ items: unknown[] }> }>;
	getMetadata(): Promise<{ info?: unknown } | null>;
	destroy(): Promise<void>;
}

interface PdfJs {
	getDocument(options: { data: Uint8Array }): { promise: Promise<PdfJsDocument> };
}

/** Opens a PDF from its bytes. */
export async function openPdf(data: Uint8Array): Promise<PdfJsDocument> {
	const pdfjs = (await loadPdfJs()) as PdfJs;
	return pdfjs.getDocument({ data }).promise;
}
