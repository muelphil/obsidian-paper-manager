/**
 * In-view filter/sort state of the paper table.
 * Bases has no public API to change a base's own filters, so tag/status/collection/search filtering
 * happens inside the view. The state is persisted per view in the .base file via config.set
 * (flat keys with simple values only). The search text is deliberately not persisted.
 */
import type { BasesViewConfig } from "obsidian";
import { inCollection } from "../../core/collections";
import type { Paper } from "../../core/paper";
import { emptyFilter, type PaperManagerSettings, type ViewFilter } from "../../core/settings";

const KEY_TAGS = "pmTags";
const KEY_STATUSES = "pmStatuses";
const KEY_COLLECTION = "pmCollection";
const KEY_SORT = "pmSort";
const KEY_WIDTHS = "pmColumnWidths";

function stringList(value: unknown): string[] {
	return Array.isArray(value) ? value.map(String) : [];
}

export function loadFilter(config: BasesViewConfig, search: string): ViewFilter {
	const filter = emptyFilter();
	filter.tags = stringList(config.get(KEY_TAGS));
	filter.statuses = stringList(config.get(KEY_STATUSES));
	const collection = config.get(KEY_COLLECTION);
	filter.collection = typeof collection === "string" ? collection : "";
	const sort = config.get(KEY_SORT);
	if (typeof sort === "string" && sort.includes("|")) {
		const i = sort.lastIndexOf("|");
		filter.sort = {
			column: sort.slice(0, i),
			direction: sort.slice(i + 1) === "DESC" ? "DESC" : "ASC",
		};
	}
	filter.search = search;
	return filter;
}

/** Writes only keys whose value changed, so the .base file is not rewritten needlessly. */
function setIfChanged(config: BasesViewConfig, key: string, value: unknown): void {
	if (JSON.stringify(config.get(key) ?? null) !== JSON.stringify(value)) config.set(key, value);
}

export function saveFilter(config: BasesViewConfig, filter: ViewFilter): void {
	setIfChanged(config, KEY_TAGS, filter.tags.length ? [...filter.tags] : null);
	setIfChanged(config, KEY_STATUSES, filter.statuses.length ? [...filter.statuses] : null);
	setIfChanged(config, KEY_COLLECTION, filter.collection || null);
	setIfChanged(
		config,
		KEY_SORT,
		filter.sort ? `${filter.sort.column}|${filter.sort.direction}` : null,
	);
}

/** Column widths are stored as "columnId=px" strings. */
export function loadWidths(config: BasesViewConfig): Map<string, number> {
	const widths = new Map<string, number>();
	for (const entry of stringList(config.get(KEY_WIDTHS))) {
		const i = entry.lastIndexOf("=");
		const px = Number(entry.slice(i + 1));
		if (i > 0 && Number.isFinite(px)) widths.set(entry.slice(0, i), px);
	}
	return widths;
}

export function saveWidths(config: BasesViewConfig, widths: Map<string, number>): void {
	const list = [...widths].map(([id, px]) => `${id}=${Math.round(px)}`);
	config.set(KEY_WIDTHS, list.length ? list : null);
}

export function isFilterActive(filter: ViewFilter): boolean {
	return (
		filter.tags.length > 0 ||
		filter.statuses.length > 0 ||
		filter.collection !== "" ||
		filter.search.trim() !== ""
	);
}

export function sameFilter(a: ViewFilter, b: ViewFilter): boolean {
	const set = (xs: string[]) => [...xs].map((x) => x.toLowerCase()).sort().join("\u0000");
	return (
		set(a.tags) === set(b.tags) &&
		set(a.statuses) === set(b.statuses) &&
		a.collection === b.collection &&
		a.search.trim() === b.search.trim() &&
		(a.sort?.column ?? "") === (b.sort?.column ?? "") &&
		(a.sort?.direction ?? "") === (b.sort?.direction ?? "")
	);
}

export function matchesFilter(paper: Paper, filter: ViewFilter, settings: PaperManagerSettings): boolean {
	if (!inCollection(paper.file, filter.collection, settings)) return false;
	if (filter.statuses.length > 0 && !filter.statuses.includes(paper.status)) return false;
	if (filter.tags.length > 0) {
		const tags = new Set(paper.tags.map((t) => t.toLowerCase()));
		if (!filter.tags.every((t) => tags.has(t.toLowerCase()))) return false;
	}
	const query = filter.search.trim().toLowerCase();
	if (query) {
		const haystack = [
			paper.title,
			paper.file.basename,
			paper.authors.join(" "),
			paper.tags.join(" "),
			paper.year,
			paper.status,
		]
			.join(" ")
			.toLowerCase();
		if (!query.split(/\s+/).every((token) => haystack.includes(token))) return false;
	}
	return true;
}
