/**
 * AI features need a model the user configured (Settings → AI models). Without one the plugin works,
 * but AI buttons and menu entries are dimmed, and using them shows a notice with a button that opens
 * the AI model settings instead of failing.
 */
import { type MenuItem, Notice } from "obsidian";
import type PaperManagerPlugin from "../main";
import { resolveModel, taskModel } from "./llm";

/** "summary": the summarizer model; "task": the model for other tasks (falls back to the summarizer model). */
export type AiUse = "summary" | "task";

export function hasModel(plugin: PaperManagerPlugin, use: AiUse): boolean {
	const s = plugin.settings;
	return use === "summary" ? resolveModel(s, s.summarizer.model) !== null : taskModel(s) !== null;
}

/** Opens the plugin settings on the AI models tab. */
export function openAiSettings(plugin: PaperManagerPlugin): void {
	plugin.settingTab.activeTab = "ai";
	const setting = (plugin.app as unknown as { setting: { open(): void; openTabById(id: string): void } }).setting;
	setting.open();
	setting.openTabById(plugin.manifest.id);
}

/** Notice for a missing model, with a button to the AI model settings. */
export function noModelNotice(plugin: PaperManagerPlugin, use: AiUse): void {
	const frag = document.createDocumentFragment();
	frag.createDiv({
		text: use === "summary" ? "Summaries need a model. Add an LLM endpoint and choose a summarizer model." : "This needs a model. Add an LLM endpoint and choose a model.",
	});
	const notice = new Notice(frag, 10000);
	const button = frag.createEl("button", { cls: "mod-cta pm-notice-button", text: "Open AI model settings" });
	notice.messageEl.appendChild(button);
	button.addEventListener("click", (evt) => {
		evt.stopPropagation();
		notice.hide();
		openAiSettings(plugin);
	});
}

/** True if a model is set; otherwise shows the notice. */
export function requireModel(plugin: PaperManagerPlugin, use: AiUse): boolean {
	if (hasModel(plugin, use)) return true;
	noModelNotice(plugin, use);
	return false;
}

/** Dims an AI button or menu entry while no model is set; it stays clickable (the click explains why). */
export function markAi(el: HTMLElement, plugin: PaperManagerPlugin, use: AiUse): void {
	if (hasModel(plugin, use)) return;
	el.addClass("pm-ai-off");
	const label = el.getAttr("aria-label");
	el.setAttr("aria-label", `${label ? label + " — " : ""}no model set up yet (click to open the AI model settings)`);
}

/** markAi for a menu entry (MenuItem keeps its element in the untyped `dom` field). */
export function markAiItem(item: MenuItem, plugin: PaperManagerPlugin, use: AiUse): void {
	const dom = (item as unknown as { dom?: HTMLElement }).dom;
	if (dom) markAi(dom, plugin, use);
}
