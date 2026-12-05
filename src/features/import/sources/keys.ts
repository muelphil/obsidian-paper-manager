/**
 * Optional API keys for metadata services. Set from the plugin settings (secret storage) before
 * lookups via applyApiKeys; sources read them when building requests.
 */
import type { App } from "obsidian";
import type { PaperManagerSettings } from "../../../core/settings";

export const apiKeys = { openAlex: "", semanticScholar: "", crossref: "" };

export function applyApiKeys(app: App, settings: PaperManagerSettings): void {
	const read = (name: string) => (name ? (app.secretStorage.getSecret(name) ?? "") : "");
	apiKeys.openAlex = read(settings.import.openAlexKeySecret);
	apiKeys.semanticScholar = read(settings.import.semanticScholarKeySecret);
	apiKeys.crossref = read(settings.import.crossrefTokenSecret);
}

/** Appends "&api_key=…" to an OpenAlex URL when a key is set. */
export function openAlexUrl(url: string): string {
	if (!apiKeys.openAlex) return url;
	return `${url}${url.includes("?") ? "&" : "?"}api_key=${encodeURIComponent(apiKeys.openAlex)}`;
}

/** Headers for Crossref requests: the Metadata Plus token when one is set. */
export function crossrefHeaders(): Record<string, string> | undefined {
	return apiKeys.crossref ? { "Crossref-Plus-API-Token": `Bearer ${apiKeys.crossref}` } : undefined;
}

/** Name of the setting that would lift a service's limits, for messages about refused requests. */
export function keyHint(sourceId: string): string {
	if (sourceId === "doi" && !apiKeys.openAlex) return "add a free OpenAlex API key in Settings → Import";
	if (sourceId === "semanticscholar" && !apiKeys.semanticScholar) return "add a Semantic Scholar API key in Settings → Import";
	return "";
}
