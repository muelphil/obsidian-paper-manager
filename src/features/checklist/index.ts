/**
 * Checklist ↔ status: task lines ("- [ ] …") that link to a paper note are tied to the paper's status.
 * Each status has a checkbox character (settings → statuses table), e.g. pending "[ ]", done "[x]",
 * deferred "[>]", irrelevant "[-]".
 *
 * Monitored tasks (settings.checklist.mode):
 *   "start"    — the task text starts with the paper link (formatting such as ** around it allowed),
 *   "anywhere" — any paper link in the task,
 *   "off"      — none.
 *
 * - Checkbox → status: changing the checkbox of a monitored task sets the paper's status (the status
 *   with that character) right away — changes are read from the editor while typing/clicking and from
 *   the metadata cache for edits made elsewhere.
 * - Checkbox → checkboxes (syncCheckboxes): all other monitored tasks linking to the paper, in this and
 *   other notes, get the same character.
 * - Status → checkboxes (statusToCheckbox): a status set in the table / note bar / MCP sets the
 *   characters of the monitored tasks.
 * - Right-click the checkbox (or the paper link) of a monitored task: menu with all statuses.
 * - styleCheckboxes: checkboxes with a status character get the status color and icon (CSS).
 *
 * Changes are detected by comparing task states before and after an edit, per note. Tasks are keyed
 * by their first paper link plus a counter, so moved lines and appended dates do not matter.
 */
import { RangeSetBuilder } from "@codemirror/state";
import { Decoration, type DecorationSet, type EditorView, ViewPlugin, type ViewUpdate } from "@codemirror/view";
import { Editor, MarkdownView, Menu, Notice, TFile, debounce, editorInfoField, getIcon, getLinkpath } from "obsidian";
import { maskCode, protectedLines } from "../../core/markdown-lines";
import { setStatus } from "../../core/actions";
import { isPaper, readPaper } from "../../core/paper";
import type { StatusOption } from "../../core/settings";
import type PaperManagerPlugin from "../../main";

const TASK = /^(\s*(?:>\s*)*(?:[-*+]|\d+[.)])\s+\[)(.)(\])/;
const LINK = /(?:\[\[([^\]|#^]+)(?:[#^][^\]|]*)?(?:\|[^\]]*)?\]\]|\[[^\]]*\]\((<[^>]+>|(?:[^()\s]|\([^)]*\))+)(?:\s+"[^"]*")?\))/g;

interface Task {
	line: number;
	char: string;
	papers: TFile[];
	key: string;
}

/** "[x]" label + colored status pill, for menu entries. */
export function statusMenuTitle(status: StatusOption | undefined, name: string, withChar: boolean): DocumentFragment {
	const frag = createFragment();
	const row = frag.createSpan({ cls: "pm-status-menu-item" });
	if (withChar) row.createEl("code", { cls: "pm-status-menu-char", text: status?.char ? `[${status.char}]` : "[ ]" });
	const pill = row.createSpan({ cls: "pm-status-pill", text: name || "no status" });
	if (status?.color) {
		pill.addClass("has-color");
		pill.style.setProperty("--pm-status-color", status.color);
	}
	if (!name) pill.addClass("is-empty");
	return frag;
}

/**
 * Replaces only the changed part of a line (here: the checkbox character), so the cursor and selection
 * elsewhere on the line stay where they are.
 */
function replaceChanged(editor: Editor, line: number, before: string, after: string): void {
	if (before === after) return;
	let start = 0;
	while (start < before.length && start < after.length && before[start] === after[start]) start++;
	let end = 0;
	while (end < before.length - start && end < after.length - start && before[before.length - 1 - end] === after[after.length - 1 - end]) end++;
	const text = after.slice(start, after.length - end);
	// A synchronized checkbox may be far from the cursor. Keep the viewport on the task.
	const cm = (editor as Editor & { cm?: EditorView }).cm;
	if (cm) {
		const offset = cm.state.doc.line(line + 1).from;
		cm.dispatch({
			changes: { from: offset + start, to: offset + before.length - end, insert: text },
			scrollIntoView: false,
		});
	} else {
		editor.replaceRange(text, { line, ch: start }, { line, ch: before.length - end });
	}
}

export function registerChecklistSync(plugin: PaperManagerPlugin): void {
	const { app } = plugin;
	const snapshots = new Map<string, Map<string, string>>();
	const statuses = new Map<string, string>(); // paper path -> last known status
	const cfg = () => plugin.settings.checklist;
	const statusByChar = (char: string) => plugin.settings.statuses.find((s) => s.name && s.char === char);
	const statusByName = (name: string) => plugin.settings.statuses.find((s) => s.name === name);

	/** Papers a task line is monitored for ([] if it is a task without such a link, null if no task). */
	const monitoredPapers = (line: string, sourcePath: string): TFile[] | null => {
		const m = TASK.exec(line);
		if (!m || cfg().mode === "off") return null;
		const rest = line.slice(m[0].length);
		const links = Array.from(maskCode(rest).matchAll(LINK)).filter((link) => !/[!\\]/.test(rest[(link.index ?? 0) - 1] ?? ""));
		if (links.length === 0) return [];
		const resolve = (l: RegExpMatchArray) => {
			try {
				const path = l[1] ?? decodeURIComponent(l[2].replace(/^<|>$/g, ""));
				if (/^[a-z]+:/i.test(path)) return null;
				return app.metadataCache.getFirstLinkpathDest(getLinkpath(path.trim()), sourcePath);
			} catch { return null; }
		};
		if (cfg().mode === "start") {
			const first = links[0];
			if (rest.slice(0, first.index ?? 0).replace(/[\s*_~=]/g, "") !== "") return [];
			const f = resolve(first);
			return f && isPaper(app, f, plugin.settings) ? [f] : [];
		}
		return links.map(resolve).filter((f): f is TFile => !!f && isPaper(app, f, plugin.settings));
	};

	const parseTasks = (sourcePath: string, data: string): Task[] => {
		const counts = new Map<string, number>();
		const tasks: Task[] = [];
		const excluded = protectedLines(data);
		data.split("\n").forEach((text, line) => {
			const m = TASK.exec(text);
			if (!m || excluded.has(line)) return;
			const papers = monitoredPapers(text, sourcePath);
			if (!papers || papers.length === 0) return;
			const n = (counts.get(papers[0].path) ?? 0) + 1;
			counts.set(papers[0].path, n);
			tasks.push({ line, char: m[2], papers, key: `${papers[0].path}#${n}` });
		});
		return tasks;
	};

	const editorFor = (file: TFile): Editor | null => {
		let editor: Editor | null = null;
		app.workspace.iterateAllLeaves((leaf) => {
			if (!editor && leaf.view instanceof MarkdownView && leaf.view.file === file && leaf.view.getMode() === "source") editor = leaf.view.editor;
		});
		return editor;
	};

	/** Rewrites lines of a note; uses the open editor if there is one (keeps cursor and undo). */
	const editLines = async (file: TFile, edit: (line: string) => string | null): Promise<void> => {
		const ed = editorFor(file);
		if (ed) {
			const excluded = protectedLines(ed.getValue());
			for (let i = 0; i < ed.lineCount(); i++) {
				if (excluded.has(i)) continue;
				const before = ed.getLine(i);
				const after = edit(before);
				if (after !== null && after !== before) replaceChanged(ed, i, before, after);
			}
			return;
		}
		await app.vault.process(file, (data) => {
			const excluded = protectedLines(data);
			return data.split("\n").map((l, n) => excluded.has(n) ? l : edit(l) ?? l).join("\n");
		});
	};

	/** Gives every monitored task linking to the paper (in all notes) the checkbox char. */
	const syncCheckboxes = async (paper: TFile, char: string): Promise<void> => {
		const sources = Object.entries(app.metadataCache.resolvedLinks)
			.filter(([source, targets]) => source !== paper.path && targets[paper.path])
			.map(([source]) => app.vault.getAbstractFileByPath(source))
			.filter((f): f is TFile => f instanceof TFile && f.extension === "md");
		for (const source of sources) {
			await editLines(source, (line) => {
				const m = TASK.exec(line);
				if (!m || m[2] === char) return null;
				const papers = monitoredPapers(line, source.path);
				if (!papers?.some((p) => p.path === paper.path)) return null;
				return m[1] + char + m[3] + line.slice(m[0].length);
			});
		}
	};

	/** Sets a paper's status and the checkboxes linking to it. */
	const applyStatus = async (paper: TFile, status: string, char?: string, quiet = false): Promise<void> => {
		const before = readPaper(app, paper, plugin.settings).status;
		if (before !== status) {
			statuses.set(paper.path, status); // known in advance: not treated as an outside change
			await setStatus(app, plugin.settings, paper, status);
			if (!quiet) new Notice(`"${readPaper(app, paper, plugin.settings).title}" → ${status || "no status"}`, 2500);
		}
		const target = char ?? statusByName(status)?.char;
		if (cfg().syncCheckboxes && target) await syncCheckboxes(paper, target);
	};

	/**
	 * @param fromEditor the content comes from an open editor; the saved file then still holds the
	 * previous state, which fills gaps in the snapshot (e.g. when the snapshot was taken while the
	 * metadata cache was still loading after start-up, so some paper links did not resolve yet).
	 */
	const onNoteContent = async (file: TFile, data: string, fromEditor: boolean) => {
		if (cfg().mode === "off") return;
		let previous = snapshots.get(file.path);
		const tasks = parseTasks(file.path, data);
		snapshots.set(file.path, new Map(tasks.map((t) => [t.key, t.char])));
		if (fromEditor && tasks.some((t) => !previous?.has(t.key))) {
			const saved = parseTasks(file.path, await app.vault.cachedRead(file));
			previous = new Map([...saved.map((t): [string, string] => [t.key, t.char]), ...(previous ?? new Map<string, string>())]);
		}
		if (!previous) return;
		for (const task of tasks) {
			const before = previous.get(task.key);
			if (before === undefined || before === task.char) continue;
			const status = statusByChar(task.char);
			for (const paper of task.papers) {
				if (status) await applyStatus(paper, status.name, task.char);
				else if (cfg().syncCheckboxes) await syncCheckboxes(paper, task.char);
			}
		}
	};

	const snapshotFile = async (file: TFile, force = false) => {
		if (!force && snapshots.has(file.path)) return;
		// From the file, not the editor: right after opening, the editor may not have loaded the text yet.
		const data = await app.vault.cachedRead(file);
		snapshots.set(file.path, new Map(parseTasks(file.path, data).map((t) => [t.key, t.char])));
	};

	// Edits in an open editor: react right away (the metadata cache follows only after saving).
	const pendingEditors = new Map<string, () => void>();
	plugin.registerEvent(
		app.workspace.on("editor-change", (editor, info) => {
			const file = info.file;
			if (!file || cfg().mode === "off" || isPaper(app, file, plugin.settings)) return;
			let run = pendingEditors.get(file.path);
			if (!run) {
				run = debounce(() => void onNoteContent(file, editor.getValue(), true), 120, true);
				pendingEditors.set(file.path, run);
			}
			run();
		}),
	);
	plugin.registerEvent(
		app.metadataCache.on("changed", (file, data) => {
			if (isPaper(app, file, plugin.settings)) {
				const status = readPaper(app, file, plugin.settings).status;
				const before = statuses.get(file.path);
				statuses.set(file.path, status);
				if (before !== undefined && before !== status && cfg().mode !== "off" && cfg().statusToCheckbox) {
					const char = statusByName(status)?.char;
					if (char) void syncCheckboxes(file, char);
				}
				return;
			}
			// Edits made outside an editor (other plugins, sync, scripts).
			if (!editorFor(file)) void onNoteContent(file, data, false);
		}),
	);
	plugin.registerEvent(app.workspace.on("file-open", (file) => file && file.extension === "md" && void snapshotFile(file, true)));
	plugin.registerEvent(
		app.vault.on("rename", (file, oldPath) => {
			const s = snapshots.get(oldPath);
			if (s) {
				snapshots.delete(oldPath);
				snapshots.set(file.path, s);
			}
		}),
	);

	// ---- Status menu (right-click on the checkbox or on the paper link) ----
	const statusMenu = (menu: Menu, papers: TFile[], onPick: (status: StatusOption | undefined, name: string) => Promise<void>) => {
		const current = readPaper(app, papers[0], plugin.settings).status;
		const options = plugin.settings.statuses.filter((s) => s.name);
		for (const s of options) {
			menu.addItem((item) =>
				item
					.setSection("paper-status")
					.setTitle(statusMenuTitle(s, s.name, true))
					.setChecked(s.name === current)
					.onClick(() => void onPick(s, s.name)),
			);
		}
		menu.addItem((item) =>
			item
				.setSection("paper-status")
				.setTitle(statusMenuTitle(undefined, "", false))
				.setChecked(current === "")
				.onClick(() => void onPick(undefined, "")),
		);
	};

	interface TaskTarget {
		line: number;
		papers: TFile[];
	}

	/**
	 * The task lines a menu acts on: the clicked line, or, when it lies inside a selection spanning
	 * several lines, every paper task in the selection.
	 */
	const targetsAt = (file: TFile, editor: Editor | null, line: number, papers: TFile[]): TaskTarget[] => {
		const ranges = (editor?.listSelections() ?? [])
			.map((r) => [Math.min(r.anchor.line, r.head.line), Math.max(r.anchor.line, r.head.line)] as const)
			.filter(([from, to]) => from !== to);
		if (!editor || !ranges.some(([from, to]) => line >= from && line <= to)) return [{ line, papers }];
		const excluded = protectedLines(editor.getValue());
		const out: TaskTarget[] = [];
		for (const [from, to] of ranges) {
			for (let l = from; l <= to; l++) {
				if (excluded.has(l)) continue;
				const text = editor.getLine(l);
				const found = TASK.test(text) ? monitoredPapers(text, file.path) : null;
				if (found?.length && !out.some((t) => t.line === l)) out.push({ line: l, papers: found });
			}
		}
		return out.length ? out : [{ line, papers }];
	};

	/** Sets the checkboxes of the target tasks and the status of their papers. */
	const pickForLines = (file: TFile, targets: TaskTarget[]) => async (status: StatusOption | undefined, name: string) => {
		// Statuses first: the checkbox edits below then find them set and add no notice per paper.
		const papers = [...new Map(targets.flatMap((t) => t.papers).map((p): [string, TFile] => [p.path, p])).values()];
		for (const paper of papers) await applyStatus(paper, name, status?.char || undefined, true);
		if (status?.char) {
			const ed = editorFor(file);
			const setLine = (text: string) => {
				const m = TASK.exec(text);
				return m ? m[1] + status.char + m[3] + text.slice(m[0].length) : text;
			};
			if (ed) {
				for (const { line } of targets) {
					const text = ed.getLine(line);
					replaceChanged(ed, line, text, setLine(text));
				}
			} else {
				await app.vault.process(file, (data) => {
					const lines = data.split("\n");
					for (const { line } of targets) if (lines[line] !== undefined) lines[line] = setLine(lines[line]);
					return lines.join("\n");
				});
			}
		}
	};

	// A right-click on a checkbox would move the editor cursor to the start of the line; keep it.
	plugin.registerDomEvent(
		activeDocument,
		"mousedown",
		(evt) => {
			if (evt.button !== 2 || !cfg().contextMenu || cfg().mode === "off") return;
			const target = evt.target as HTMLElement | null;
			if (target?.closest?.(".markdown-source-view input.task-list-item-checkbox")) {
				evt.preventDefault();
				evt.stopPropagation();
			}
		},
		{ capture: true },
	);

	// Right-click on a task checkbox (Live Preview and Reading mode); capture phase, before Obsidian's menu.
	plugin.registerDomEvent(
		activeDocument,
		"contextmenu",
		(evt) => {
			if (!cfg().contextMenu || cfg().mode === "off") return;
			const target = evt.target as HTMLElement | null;
			const checkbox = target?.closest?.("input.task-list-item-checkbox, .task-list-label");
			if (!checkbox) return;
			const view = app.workspace.getActiveViewOfType(MarkdownView);
			const file = view?.file;
			if (!view || !file || !view.containerEl.contains(checkbox)) return;
			let line = -1;
			const li = checkbox.closest("li[data-line]");
			if (li) {
				// Reading mode: data-line is relative to the section; find the task line by its text instead.
				const text = li.textContent?.trim().slice(0, 40) ?? "";
				const lines = view.data.split("\n");
				line = lines.findIndex((l) => TASK.test(l) && l.includes(text.slice(0, 20)));
			} else {
				const cm = (view.editor as Editor & { cm?: EditorView }).cm;
				if (cm) line = cm.state.doc.lineAt(cm.posAtDOM(checkbox)).number - 1;
			}
			if (line < 0) return;
			const text = view.getMode() === "source" ? view.editor.getLine(line) : view.data.split("\n")[line];
			if (protectedLines(view.getMode() === "source" ? view.editor.getValue() : view.data).has(line)) return;
			const papers = monitoredPapers(text ?? "", file.path);
			if (!papers || papers.length === 0) return;
			evt.preventDefault();
			evt.stopPropagation();
			const menu = new Menu();
			const editor = view.getMode() === "source" ? view.editor : null;
			statusMenu(menu, papers, pickForLines(file, targetsAt(file, editor, line, papers)));
			menu.showAtMouseEvent(evt);
		},
		{ capture: true },
	);
	// Right-click on the paper link in the editor: same menu in the editor's context menu.
	plugin.registerEvent(
		app.workspace.on("editor-menu", (menu, editor, info) => {
			const source = info.file;
			if (!source || !cfg().contextMenu) return;
			const line = editor.getCursor().line;
			if (protectedLines(editor.getValue()).has(line)) return;
			const own = monitoredPapers(editor.getLine(line), source.path) ?? [];
			const targets = targetsAt(source, editor, line, own);
			// The cursor line of a selection may hold no paper; the menu then shows the first selected task's status.
			const papers = own.length ? own : (targets[0]?.papers ?? []);
			if (papers.length === 0) return;
			menu.addSeparator();
			statusMenu(menu, papers, pickForLines(source, targets));
		}),
	);

	// ---- Checkbox styles: each paper task gets its status color (--pm-task-color) and icon (--pm-task-icon)
	// as variables; the rules in styles.css draw the checkbox with them, also over themes' own checkbox styles. ----
	interface TaskStyle {
		cls: string;
		props: Record<string, string>;
	}
	let taskStyles = new Map<string, TaskStyle>();
	let styleVersion = 0;
	const updateStyles = () => {
		taskStyles = new Map();
		styleVersion++;
		if (plugin.settings.checklist.styleCheckboxes) {
			for (const s of plugin.settings.statuses) {
				if (!s.char || s.char.length !== 1) continue;
				const props: Record<string, string> = {};
				let cls = "pm-task-styled";
				// Unchecked boxes (" ") use the color for the outline only; see styles.css.
				if (s.color) props["--pm-task-color"] = s.color;
				// Checked statuses always draw their marker themselves (a check without an icon of their own),
				// because themes may replace the marker for characters such as ">".
				const svg = s.char !== " " ? getIcon(s.icon || "check") : null;
				if (svg) {
					svg.setAttribute("xmlns", "http://www.w3.org/2000/svg");
					svg.setAttribute("stroke", "black");
					svg.setAttribute("stroke-width", "3");
					props["--pm-task-icon"] = `url("data:image/svg+xml,${encodeURIComponent(svg.outerHTML)}")`;
					cls += " pm-task-icon";
				}
				if (Object.keys(props).length) taskStyles.set(s.char, { cls, props });
			}
		}
		// Rebuild the editor decorations and re-render open reading views with the new styles.
		app.workspace.updateOptions();
		for (const leaf of app.workspace.getLeavesOfType("markdown")) {
			if (leaf.view instanceof MarkdownView && leaf.view.getMode() === "preview") leaf.view.previewMode.rerender(true);
		}
	};
	const taskChar = (text: string) => /^\s*(?:[-*+]|\d+[.)])\s+\[(.)\]/.exec(text)?.[1];
	const styleAttr = (props: Record<string, string>) => Object.entries(props).map(([k, v]) => `${k}: ${v}`).join("; ");

	// ---- Paper tasks are not struck through when checked (other tasks keep Obsidian's style) ----
	const isPaperTask = (text: string, sourcePath: string) => (monitoredPapers(text, sourcePath)?.length ?? 0) > 0;
	const exclusions = new WeakMap<object, Set<number>>();
	const buildDecorations = (view: EditorView): DecorationSet => {
		const builder = new RangeSetBuilder<Decoration>();
		const path = view.state.field(editorInfoField, false)?.file?.path;
		if (!path || cfg().mode === "off") return builder.finish();
		const doc = view.state.doc;
		let excluded = exclusions.get(doc);
		for (const { from, to } of view.visibleRanges) {
			for (let pos = from; pos <= to; ) {
				const line = view.state.doc.lineAt(pos);
				if (isPaperTask(line.text, path)) {
					if (!excluded) {
						excluded = protectedLines(doc.toString());
						exclusions.set(doc, excluded);
					}
					if (excluded.has(line.number - 1)) {
						pos = line.to + 1;
						continue;
					}
					const style = taskStyles.get(taskChar(line.text) ?? "");
					builder.add(
						line.from,
						line.from,
						Decoration.line(style ? { class: `pm-paper-task ${style.cls}`.trim(), attributes: { style: styleAttr(style.props) } } : { class: "pm-paper-task" }),
					);
				}
				pos = line.to + 1;
			}
		}
		return builder.finish();
	};
	plugin.registerEditorExtension(
		ViewPlugin.fromClass(
			class {
				decorations: DecorationSet;
				version = styleVersion;
				constructor(view: EditorView) {
					this.decorations = buildDecorations(view);
				}
				update(update: ViewUpdate) {
					if (update.docChanged || update.viewportChanged || this.version !== styleVersion) {
						this.version = styleVersion;
						this.decorations = buildDecorations(update.view);
					}
				}
			},
			{ decorations: (v) => v.decorations },
		),
	);
	plugin.registerMarkdownPostProcessor((el, ctx) => {
		if (cfg().mode === "off") return;
		el.querySelectorAll<HTMLElement>("li.task-list-item").forEach((li) => {
			const info = ctx.getSectionInfo(li);
			const lineNo = info ? info.lineStart + Number(li.getAttr("data-line") ?? 0) : -1;
			const text = info && lineNo >= 0 ? info.text.split("\n")[lineNo] : undefined;
			if (text === undefined || !isPaperTask(text, ctx.sourcePath)) return;
			li.addClass("pm-paper-task");
			// Unchecked items have no (or an empty) data-task in reading view.
			const style = taskStyles.get(li.getAttr("data-task") || " ");
			if (style) {
				li.addClasses(style.cls.split(" "));
				// On the checkbox itself: variables on the list item would also reach nested tasks.
				li.querySelector<HTMLElement>(":scope > input.task-list-item-checkbox, :scope > p > input.task-list-item-checkbox")?.setCssProps(style.props);
			}
		});
	});


	function init(): void {
		snapshots.clear();
		for (const file of app.vault.getMarkdownFiles()) {
			if (isPaper(app, file, plugin.settings)) statuses.set(file.path, readPaper(app, file, plugin.settings).status);
			else {
				const cache = app.metadataCache.getFileCache(file);
				if (cache?.listItems?.some((i) => i.task !== undefined) && cache.links?.length) void snapshotFile(file, true);
			}
		}
	}
	plugin.registerEvent(
		plugin.events.on("settings-changed", () => {
			init();
			updateStyles();
		}),
	);
	app.workspace.onLayoutReady(() => {
		init();
		updateStyles();
		const ref = app.metadataCache.on("resolved", () => {
			app.metadataCache.offref(ref);
			init();
		});
		plugin.registerEvent(ref);
	});
}
