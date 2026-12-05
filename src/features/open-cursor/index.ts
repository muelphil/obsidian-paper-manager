/**
 * Keeps a callout at the top of a paper note (typically the summary) rendered when the note opens.
 *
 * Obsidian places the cursor on the first body line of a freshly opened note. In Live Preview a
 * callout containing the cursor is shown as raw markdown. When a paper opens with the cursor at
 * the very start of such a callout, the cursor is moved to the first line below it.
 */
import { MarkdownView, TFile } from "obsidian";
import { isPaper } from "../../core/paper";
import type PaperManagerPlugin from "../../main";

export function registerOpenCursor(plugin: PaperManagerPlugin): void {
	const { app } = plugin;

	/** Returns true once the cursor was moved. */
	const adjust = (file: TFile): boolean => {
		const view = app.workspace.getActiveViewOfType(MarkdownView);
		if (!view || view.file !== file || view.getMode() !== "source") return false;

		const editor = view.editor;
		if (editor.somethingSelected()) return false;
		const cursor = editor.getCursor();
		if (cursor.ch !== 0) return false;

		// The cursor must sit on the first body line, i.e. where Obsidian puts it on open.
		const fmEnd = app.metadataCache.getFileCache(file)?.frontmatterPosition?.end.line ?? -1;
		let first = fmEnd + 1;
		while (first < editor.lineCount() && editor.getLine(first).trim() === "") first++;
		if (cursor.line > first || cursor.line <= fmEnd) return false;
		if (!/^>\s*\[!/.test(editor.getLine(first))) return false;

		let below = first;
		while (below < editor.lineCount() && editor.getLine(below).startsWith(">")) below++;
		if (below >= editor.lineCount()) return false; // the callout runs to the end of the note
		// Moving the cursor may scroll it into view; the note should stay where it opened.
		const top = editor.getScrollInfo().top;
		editor.setCursor({ line: below, ch: 0 });
		const restore = () => editor.scrollTo(null, top);
		restore();
		window.setTimeout(restore, 50);
		window.setTimeout(restore, 200);
		return true;
	};

	let pending: number | null = null;
	const stop = () => {
		if (pending !== null) window.clearInterval(pending);
		pending = null;
	};
	plugin.register(stop);

	plugin.registerEvent(
		app.workspace.on("file-open", (file) => {
			stop();
			if (!file || !plugin.settings.keepLeadingCalloutRendered) return;
			if (!isPaper(app, file, plugin.settings)) return;
			// Obsidian sets the initial cursor some time after the event (observed: 100-300 ms),
			// so watch for it briefly instead of guessing one delay.
			let tries = 0;
			pending = window.setInterval(() => {
				if (adjust(file) || ++tries >= 30) stop();
			}, 40);
		}),
	);
}
