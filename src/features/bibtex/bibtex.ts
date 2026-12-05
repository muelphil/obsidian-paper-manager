/** BibTeX: a small parser (for sources that publish .bib files) and a generator. Pure functions. */

export interface BibEntry {
	type: string;
	key: string;
	fields: Record<string, string>;
}

const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];

/** Parses the first entry of a BibTeX string. Handles "quoted", {braced} and bare values. */
export function parseBibtex(source: string): BibEntry | null {
	const head = /@(\w+)\s*\{\s*([^,\s]+)\s*,/.exec(source);
	if (!head) return null;
	const fields: Record<string, string> = {};
	let i = head.index + head[0].length;
	const n = source.length;
	while (i < n) {
		const nameMatch = /^[\s,]*([A-Za-z][\w-]*)\s*=\s*/.exec(source.slice(i));
		if (!nameMatch) break;
		i += nameMatch[0].length;
		let value: string;
		if (source[i] === "{") {
			let depth = 0;
			const start = i + 1;
			for (; i < n; i++) {
				if (source[i] === "{") depth++;
				else if (source[i] === "}" && --depth === 0) break;
			}
			value = source.slice(start, i);
			i++;
		} else if (source[i] === '"') {
			const start = i + 1;
			let depth = 0;
			for (i = start; i < n; i++) {
				if (source[i] === "{") depth++;
				else if (source[i] === "}") depth--;
				else if (source[i] === '"' && depth === 0 && source[i - 1] !== "\\") break;
			}
			value = source.slice(start, i);
			i++;
		} else {
			const bare = /^[^,}\n]*/.exec(source.slice(i))?.[0] ?? "";
			value = bare.trim();
			i += bare.length;
		}
		fields[nameMatch[1].toLowerCase()] = value
			.replace(/\s+/g, " ")
			.replace(/[{}]/g, "")
			.trim();
	}
	return { type: head[1].toLowerCase(), key: head[2], fields };
}

/** "Last, First and Last2, First2" -> ["First Last", "First2 Last2"] */
export function parseBibAuthors(value: string): string[] {
	return value
		.split(/\s+and\s+/i)
		.map((name) => {
			const [last, first] = name.split(",").map((p) => p.trim());
			return first ? `${first} ${last}` : last;
		})
		.filter(Boolean);
}

/** Month name or number -> "01".."12", or "" if unknown. */
export function bibMonth(value: string | undefined): string {
	if (!value) return "";
	const v = value.trim().toLowerCase();
	const index = MONTHS.indexOf(v.slice(0, 3));
	if (index >= 0) return String(index + 1).padStart(2, "0");
	const num = Number(v);
	return num >= 1 && num <= 12 ? String(num).padStart(2, "0") : "";
}

export interface BibInput {
	title: string;
	authors: string[];
	year: string;
	arxivId: string;
	doi: string;
	venue: string;
	url: string;
}

function lastName(author: string): string {
	const parts = author.trim().split(/\s+/);
	return parts[parts.length - 1] ?? "";
}

/**
 * Citekey from a pattern. Tokens: {auth} first author's last name (lowercase ASCII), {Auth} the same
 * capitalized, {year}, {title} first significant title word (lowercase), {Title} capitalized.
 */
export function citekeyFromPattern(paper: BibInput, pattern: string): string {
	const ascii = (s: string) =>
		s
			.normalize("NFKD")
			.replace(/[̀-ͯ]/g, "")
			.replace(/[^A-Za-z0-9]/g, "");
	const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
	const stop = new Set(["a", "an", "the", "on", "of", "for", "and", "to", "in", "with", "is", "are", "towards", "toward"]);
	const auth = ascii(lastName(paper.authors[0] ?? "anon")).toLowerCase();
	const word = ascii(paper.title.split(/[^\p{L}\p{N}]+/u).find((w) => w && !stop.has(w.toLowerCase())) ?? "").toLowerCase();
	const key = (pattern || "{auth}{year}")
		.replace(/\{auth\}/g, auth)
		.replace(/\{Auth\}/g, cap(auth))
		.replace(/\{year\}/g, paper.year)
		.replace(/\{title\}/g, word)
		.replace(/\{Title\}/g, cap(word))
		.replace(/[^A-Za-z0-9_:.-]/g, "");
	return key || "paper";
}

/** "friel2024ragbench": first author's last name + year + first significant title word. */
export function citekey(paper: BibInput): string {
	const ascii = (s: string) =>
		s
			.normalize("NFKD")
			.replace(/[̀-ͯ]/g, "")
			.toLowerCase()
			.replace(/[^a-z0-9]/g, "");
	const stop = new Set(["a", "an", "the", "on", "of", "for", "and", "to", "in", "with", "is", "are", "towards", "toward"]);
	const word = paper.title.split(/[^\p{L}\p{N}]+/u).find((w) => w && !stop.has(w.toLowerCase())) ?? "";
	return ascii(lastName(paper.authors[0] ?? "anon")) + paper.year + ascii(word);
}

/** One-line BibTeX entry (one line so that it can be embedded in YAML or lists safely). */
export function toBibtex(paper: BibInput, key = citekey(paper)): string {
	const fields: [string, string][] = [
		["title", paper.title],
		["author", paper.authors.join(" and ")],
		["year", paper.year],
	];
	let type = "article";
	if (paper.venue) {
		const proceedings = /proceedings|conference|workshop|symposium/i.test(paper.venue);
		type = proceedings ? "inproceedings" : "article";
		fields.push([proceedings ? "booktitle" : "journal", paper.venue]);
	} else if (paper.arxivId) {
		type = "misc";
	}
	if (paper.arxivId) {
		fields.push(["eprint", paper.arxivId.replace(/v\d+$/, "")], ["archivePrefix", "arXiv"]);
	}
	if (paper.doi) fields.push(["doi", paper.doi]);
	if (paper.url) fields.push(["url", paper.url]);
	const body = fields
		.filter(([, value]) => value)
		.map(([name, value]) => `${name} = {${value.replace(/[{}]/g, "")}}`)
		.join(", ");
	return `@${type}{${key}, ${body}}`;
}

/** Parses every entry of a BibTeX file (comments and @string/@preamble blocks are skipped). */
export function parseBibtexAll(source: string): BibEntry[] {
	return source
		.split(/(?=@\w+\s*\{)/)
		.map((chunk) => parseBibtex(chunk))
		.filter((e): e is BibEntry => e !== null && !["string", "preamble", "comment"].includes(e.type));
}
