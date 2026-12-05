/**
 * OpenReview: forum/pdf links; metadata from the OpenReview API (v2, then v1).
 * Note: OpenReview may answer automated requests with a challenge (HTTP 403). The lookup then
 * fails with a clear message; importing such a paper by its title still works.
 */
import { HttpError, getJson } from "../../../core/http";
import { emptyMetadata, type FoundReference, type PaperMetadata, type PaperSource } from "../types";

const PATTERN = /https?:\/\/(?:www\.)?openreview\.net\/(?:forum|pdf)\?id=([\w-]+)/gi;

interface Note {
	cdate?: number;
	pdate?: number;
	content?: Record<string, unknown>;
}

/** API v2 wraps values as { value }, v1 stores them directly. */
function field(content: Record<string, unknown> | undefined, name: string): unknown {
	const raw = content?.[name];
	if (raw && typeof raw === "object" && !Array.isArray(raw) && "value" in raw) {
		return (raw as { value: unknown }).value;
	}
	return raw;
}

async function fetchNote(id: string): Promise<Note | null> {
	for (const base of ["https://api2.openreview.net", "https://api.openreview.net"]) {
		try {
			const data = await getJson<{ notes?: Note[] }>(`${base}/notes?id=${encodeURIComponent(id)}`);
			if (data.notes?.[0]) return data.notes[0];
		} catch (e) {
			if (e instanceof HttpError && e.status === 403) {
				throw new Error("OpenReview blocked the automated request; import this paper by its title instead");
			}
			if (!(e instanceof HttpError)) throw e;
		}
	}
	return null;
}

export const openReviewSource: PaperSource = {
	id: "openreview",
	name: "OpenReview",

	extract(input: string): FoundReference[] {
		return Array.from(input.matchAll(PATTERN), (m) => ({
			sourceId: "openreview",
			id: m[1],
			original: m[0],
			index: m.index ?? 0,
		}));
	},

	async fetch(ids: string[]): Promise<Map<string, PaperMetadata>> {
		const result = new Map<string, PaperMetadata>();
		for (const id of ids) {
			const note = await fetchNote(id);
			const title = field(note?.content, "title");
			if (!note || typeof title !== "string") continue;
			const meta = emptyMetadata("openreview");
			meta.title = title.replace(/\s+/g, " ").trim();
			const authors = field(note.content, "authors");
			meta.authors = Array.isArray(authors) ? authors.map(String) : [];
			const abstract = field(note.content, "abstract");
			meta.abstract = typeof abstract === "string" ? abstract.replace(/\s+/g, " ").trim() : "";
			const venue = field(note.content, "venue");
			meta.venue = typeof venue === "string" ? venue : "";
			const time = note.pdate ?? note.cdate;
			meta.date = time ? new Date(time).toISOString().slice(0, 10) : "";
			meta.url = `https://openreview.net/forum?id=${id}`;
			meta.pdfUrl = `https://openreview.net/pdf?id=${id}`;
			result.set(id, meta);
		}
		return result;
	},
};
