/**
 * Notes that start with a byte order mark (U+FEFF, left by some editors and importers) trip up Obsidian:
 * processFrontMatter does not find their frontmatter and puts a second block above it (which hides the
 * note's properties), and the link update after a rename edits one character off. The mark is removed
 * before such writes. vault.read() drops the mark while decoding, so it is detected in the raw bytes.
 */
import type { App, TFile } from "obsidian";

export async function hasByteOrderMark(app: App, file: TFile): Promise<boolean> {
	const head = new Uint8Array((await app.vault.adapter.readBinary(file.path)).slice(0, 3));
	return head[0] === 0xef && head[1] === 0xbb && head[2] === 0xbf;
}

/** Rewrites the note without the mark (the decoded text no longer contains it). */
export async function removeByteOrderMark(app: App, file: TFile): Promise<boolean> {
	if (!(await hasByteOrderMark(app, file))) return false;
	await app.vault.modify(file, (await app.vault.read(file)).replace(/^\uFEFF+/, ""));
	return true;
}

export async function editFrontmatter(app: App, file: TFile, fn: (fm: Record<string, unknown>) => void): Promise<void> {
	await removeByteOrderMark(app, file);
	await app.fileManager.processFrontMatter(file, fn);
}
