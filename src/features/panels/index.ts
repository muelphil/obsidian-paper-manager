/**
 * Sidebar panels: "Paper collections" (left) and "Papers in this note" (right).
 *
 * Both are added to the sidebars automatically and stay there until the user closes them. A closed panel
 * is remembered per device (the workspace layout is per device too, e.g. workspace-mobile.json), so it is
 * not forced back; the ribbon icons, the commands or Settings → Add panels bring it back.
 */
import { EditorView } from "@codemirror/view";
import { debounce, editorInfoField, type WorkspaceLeaf } from "obsidian";
import type PaperManagerPlugin from "../../main";
import { COLLECTIONS_VIEW, CollectionsView } from "./collections-view";
import { LINKED_VIEW, LinkedPapersView } from "./linked-papers-view";

const PANELS: [type: string, side: "left" | "right"][] = [
	[COLLECTIONS_VIEW, "left"],
	[LINKED_VIEW, "right"],
];
/** localStorage keys (per vault and device): panels the user closed, panels added before. */
const CLOSED_KEY = "paper-manager-plus-closed-panels";
const ADDED_KEY = "paper-manager-plus-added-panels";

function load(plugin: PaperManagerPlugin, key: string): string[] {
	const value: unknown = plugin.app.loadLocalStorage(key);
	return Array.isArray(value) ? value.filter((v): v is string => typeof v === "string") : [];
}

function store(plugin: PaperManagerPlugin, key: string, list: string[]): void {
	plugin.app.saveLocalStorage(key, list.length ? list : null);
}

async function reveal(plugin: PaperManagerPlugin, type: string, side: "left" | "right"): Promise<void> {
	const { workspace } = plugin.app;
	let leaf: WorkspaceLeaf | null = workspace.getLeavesOfType(type)[0] ?? null;
	if (!leaf) {
		leaf = side === "left" ? workspace.getLeftLeaf(false) : workspace.getRightLeaf(false);
		await leaf?.setViewState({ type, active: true });
	}
	if (leaf) await workspace.revealLeaf(leaf);
}

export function registerPanels(plugin: PaperManagerPlugin): void {
	plugin.registerView(COLLECTIONS_VIEW, (leaf) => new CollectionsView(leaf, plugin));
	plugin.registerView(LINKED_VIEW, (leaf) => new LinkedPapersView(leaf, plugin));
	plugin.addRibbonIcon("library", "Paper collections", () => void reveal(plugin, COLLECTIONS_VIEW, "left"));
	plugin.addRibbonIcon("book-open", "Papers in this note", () => void reveal(plugin, LINKED_VIEW, "right"));
	plugin.addCommand({ id: "open-collections-panel", name: "Open the paper collections panel", callback: () => void reveal(plugin, COLLECTIONS_VIEW, "left") });
	plugin.addCommand({ id: "open-linked-papers-panel", name: "Open the papers-in-this-note panel", callback: () => void reveal(plugin, LINKED_VIEW, "right") });

	const counts = new Map<string, number>();
	const count = (type: string) => plugin.app.workspace.getLeavesOfType(type).length;

	plugin.app.workspace.onLayoutReady(async () => {
		const closed = load(plugin, CLOSED_KEY);
		const added = load(plugin, ADDED_KEY);
		const { workspace } = plugin.app;
		for (const [type, side] of PANELS) {
			if (count(type) > 0 || closed.includes(type)) continue;
			const leaf = side === "left" ? workspace.getLeftLeaf(false) : workspace.getRightLeaf(false);
			// The first time on this device the panel comes to the front, so it is seen; later it is only restored.
			await leaf?.setViewState({ type, active: !added.includes(type) });
			if (leaf && !added.includes(type)) await workspace.revealLeaf(leaf);
		}
		store(plugin, ADDED_KEY, [...new Set([...added, ...PANELS.map(([t]) => t)])]);
		for (const [type] of PANELS) counts.set(type, count(type));

		// A panel that disappears while the plugin is running was closed by the user: don't add it back.
		plugin.registerEvent(
			workspace.on("layout-change", () => {
				if (!(plugin as unknown as { _loaded: boolean })._loaded) return;
				let list = load(plugin, CLOSED_KEY);
				for (const [type] of PANELS) {
					const n = count(type);
					if (n === 0 && (counts.get(type) ?? 0) > 0 && !list.includes(type)) list.push(type);
					if (n > 0) list = list.filter((t) => t !== type);
					counts.set(type, n);
				}
				store(plugin, CLOSED_KEY, list);
			}),
		);
	});

	// Text selected in an editor: the panel highlights the papers linked in it.
	const emit = debounce((path: string, text: string) => plugin.events.trigger("editor-selection", path, text), 120, true);
	plugin.registerEditorExtension(
		EditorView.updateListener.of((update) => {
			if (!update.selectionSet && !update.focusChanged) return;
			const path = update.state.field(editorInfoField, false)?.file?.path;
			if (!path) return;
			const text = update.state.selection.ranges
				.filter((r) => !r.empty)
				.map((r) => update.state.sliceDoc(r.from, r.to))
				.join("\n");
			emit(path, text);
		}),
	);
}

/** Adds the panels that are missing from the sidebars; with show, also brings both to the front. */
export async function addPanels(plugin: PaperManagerPlugin, show: boolean): Promise<void> {
	const { workspace } = plugin.app;
	if (workspace.getLeavesOfType(COLLECTIONS_VIEW).length === 0) await workspace.getLeftLeaf(false)?.setViewState({ type: COLLECTIONS_VIEW, active: false });
	if (workspace.getLeavesOfType(LINKED_VIEW).length === 0) await workspace.getRightLeaf(false)?.setViewState({ type: LINKED_VIEW, active: false });
	if (show) {
		await reveal(plugin, COLLECTIONS_VIEW, "left");
		await reveal(plugin, LINKED_VIEW, "right");
	}
}
