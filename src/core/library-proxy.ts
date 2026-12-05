/**
 * Library proxy (EZproxy, OpenAthens redirector, ...): opens publisher pages through the library, so
 * the institution's licences apply. Optional: without a proxy in the settings, nothing offers it.
 *
 * Accepted settings values:
 * - a host, e.g. "kb-ku.idm.oclc.org" (EZproxy, becomes https://kb-ku.idm.oclc.org/login?url=<page>)
 * - a prefix the page URL is appended to, e.g. "https://proxy.example.edu/login?url="
 * - a pattern with {url}, e.g. "https://go.openathens.net/redirector/example.edu?url={url}"
 */
import type { PaperManagerSettings } from "./settings";

export function hasLibraryProxy(settings: PaperManagerSettings): boolean {
	return settings.import.libraryProxy.trim() !== "";
}

/** The page opened through the library proxy, or "" when no proxy is set. */
export function viaLibrary(settings: PaperManagerSettings, page: string): string {
	const proxy = settings.import.libraryProxy.trim();
	if (!proxy || !page) return "";
	if (proxy.includes("{url}")) return proxy.replace("{url}", encodeURIComponent(page));
	if (/^https?:\/\//i.test(proxy)) return proxy + page;
	return `https://${proxy.replace(/\/+$/, "")}/login?url=${page}`;
}
