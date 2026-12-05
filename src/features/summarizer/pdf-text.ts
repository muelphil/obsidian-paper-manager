/** Extracts the text of a PDF in the vault with the pdf.js build that ships with Obsidian. */
import { App, TFile } from "obsidian";
import { openPdf } from "../../core/pdfjs";

interface TextItem {
	str?: string;
	hasEOL?: boolean;
}

export async function extractPdfText(app: App, file: TFile, maxChars: number): Promise<{ text: string; truncated: boolean; pages: number }> {
	const data = await app.vault.readBinary(file);
	const doc = await openPdf(new Uint8Array(data));
	const parts: string[] = [];
	let length = 0;
	let truncated = false;
	try {
		for (let n = 1; n <= doc.numPages; n++) {
			const page = await doc.getPage(n);
			const content = await page.getTextContent();
			const text = (content.items as TextItem[])
				.map((item) => (item.str ?? "") + (item.hasEOL ? "\n" : ""))
				.join("")
				.replace(/[ \t]+\n/g, "\n")
				.replace(/-\n(?=[a-z])/g, "") // re-join words hyphenated at line ends
				.trim();
			parts.push(text);
			length += text.length;
			if (length >= maxChars) {
				truncated = n < doc.numPages || length > maxChars;
				break;
			}
		}
		return { text: parts.join("\n\n").slice(0, maxChars), truncated, pages: doc.numPages };
	} finally {
		void doc.destroy();
	}
}
