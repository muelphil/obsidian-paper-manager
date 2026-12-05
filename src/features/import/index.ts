/** Feature 3: paper import. Opens the import dialog, or reopens the one whose job is still running. */
import { Notice } from "obsidian";
import { listCollections, paperFolderOf } from "../../core/collections";
import type { ImportMode } from "../../core/settings";
import type PaperManagerPlugin from "../../main";
import { ImportModal, ImportSession } from "./import-modal";
import type { Candidate, ImportResult } from "./types";

export interface ImportContext {
	/** Preferred collection folder (e.g. the one shown in the table). */
	folder?: string;
	/** Text to prefill the input with. */
	text?: string;
	mode?: ImportMode;
	/** Already resolved candidates: the dialog starts at the "Check" step. */
	candidates?: Candidate[];
	title?: string;
	/** Runs after the import; its return text is shown in the dialog. */
	onFinished?: (results: ImportResult[]) => Promise<string | void>;
}

export function openImport(plugin: PaperManagerPlugin, context: ImportContext = {}): void {
	const running = plugin.jobs.running;
	if (running) {
		new Notice("A job is still running; showing it instead.");
		running.reopen();
		return;
	}
	const collection = context.folder || listCollections(plugin.app, plugin.settings)[0] || "";
	const folder = collection ? paperFolderOf(plugin.app, collection, plugin.settings) : "";
	const session = new ImportSession(plugin, { ...context, folder });
	if (context.title) session.title = context.title;
	session.onFinished = context.onFinished;
	new ImportModal(plugin, session).open();
}
