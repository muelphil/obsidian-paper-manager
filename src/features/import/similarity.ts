/** Title normalization and similarity (normalized Levenshtein distance). */

export function normalizeTitle(title: string): string {
	return title
		.toLowerCase()
		.normalize("NFKD")
		.replace(/[̀-ͯ]/g, "")
		.replace(/[^a-z0-9]+/g, " ")
		.trim();
}

export function levenshtein(a: string, b: string): number {
	if (a === b) return 0;
	if (a.length === 0) return b.length;
	if (b.length === 0) return a.length;
	let previous = Array.from({ length: b.length + 1 }, (_, i) => i);
	for (let i = 1; i <= a.length; i++) {
		const current = [i];
		for (let j = 1; j <= b.length; j++) {
			const cost = a.charCodeAt(i - 1) === b.charCodeAt(j - 1) ? 0 : 1;
			current[j] = Math.min(previous[j] + 1, current[j - 1] + 1, previous[j - 1] + cost);
		}
		previous = current;
	}
	return previous[b.length];
}

/** 1 = identical after normalization, 0 = nothing in common. */
export function titleSimilarity(a: string, b: string): number {
	const x = normalizeTitle(a);
	const y = normalizeTitle(b);
	if (!x || !y) return 0;
	return 1 - levenshtein(x, y) / Math.max(x.length, y.length);
}

/** arXiv id without its version suffix, lower-cased. */
export function arxivBase(id: string): string {
	return id.trim().toLowerCase().replace(/v\d+$/, "");
}
