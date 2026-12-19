import { getFrontMatterInfo } from "obsidian";

/** Read the current editor text, including changes not yet in the metadata cache. */
export function protectedLines(data: string): Set<number> {
	const excluded = new Set<number>();
	const first = data.slice(0, getFrontMatterInfo(data).contentStart).split("\n").length - 1;
	let fence = "";
	data.split("\n").forEach((line, n) => {
		if (n < first) {
			excluded.add(n);
			return;
		}
		const marker = /^\s*(?:>\s*)*(`{3,}|[~]{3,})(.*)$/.exec(line);
		if (fence) {
			excluded.add(n);
			if (marker && marker[1].startsWith(fence) && !marker[2].trim()) fence = "";
		} else if (marker) {
			fence = marker[1];
			excluded.add(n);
		}
	});
	return excluded;
}

/** Replace inline code with spaces without shifting later link offsets. */
export function maskCode(line: string): string {
	return line.replace(/(`+).*?\1/g, (code) => " ".repeat(code.length));
}
