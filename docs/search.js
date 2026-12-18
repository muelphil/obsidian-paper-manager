// Index the pages linked in the sidebar, including tables and lists. Use Docsify's own
// Markdown parser and heading IDs so results link directly to the matching section.
function docsSearch(hook, vm) {
	const normalize = text => text.toLowerCase().replace(/\s+/g, " ").trim();
	async function sections(path) {
		const response = await fetch(vm.router.getFile(path));
		if (!response.ok) throw new Error(path);
		const tokens = marked.lexer(await response.text());
		const entries = [];
		Docsify.slugify.clear();
		for (const token of tokens) {
			if (token.type === "heading") {
				const id = Docsify.slugify(token.text.replaceAll("'", "&#39;"));
				const title = token.text.replaceAll("`", "");
				entries.push({ title, url: vm.router.toURL(path, { id }), body: "" });
			} else if (entries.length) {
				entries.at(-1).body += token.raw;
			}
		}
		Docsify.slugify.clear();
		return entries.map(entry => ({
			...entry, page: entries[0].title,
			body: entry.body.replace(/\[([^\]]+)\]\([^)]+\)/g, "$1").replace(/[*`|]/g, "").replace(/\s+/g, " ").trim(),
		}));
	}

	hook.ready(() => {
		const links = document.querySelectorAll(".sidebar-nav a:not(.section-link)");
		const paths = new Set(Array.from(links, a => vm.router.parse(a.href).path));
		const search = document.createElement("div");
		search.className = "docs-search";
		search.setAttribute("role", "search");
		search.innerHTML = '<input type="search" aria-label="Search the docs" placeholder="Search the docs"><div aria-live="polite"></div>';
		document.querySelector(".sidebar-nav").before(search);
		const input = search.querySelector("input");
		const results = search.querySelector("div");
		let index;
		let incomplete = false;

		function render() {
			results.replaceChildren();
			const query = normalize(input.value);
			if (!query) return;
			if (!index) {
				results.textContent = "Loading documentation…";
				return;
			}
			const words = query.split(" ");
			const matches = [];
			for (const entry of index) {
				const title = normalize(entry.title);
				const text = normalize(entry.body);
				if (!words.every(word => title.includes(word) || text.includes(word))) continue;
				const score = title === query ? 4 : title.includes(query) ? 3 : text.includes(query) ? 2 : 1;
				matches.push({ ...entry, score, position: text.indexOf(query) });
			}
			if (!matches.length) results.textContent = "No matching sections.";
			if (incomplete) results.append(" Some pages could not be searched.");
			for (const match of matches.sort((a, b) => b.score - a.score)) {
				const link = document.createElement("a");
				link.href = match.url;
				const heading = document.createElement("strong");
				heading.textContent = match.page === match.title ? match.title : match.page + " › " + match.title;
				const snippet = document.createElement("small");
				const start = Math.max(0, match.position - 40);
				snippet.textContent = (start ? "…" : "") + match.body.slice(start, start + 130) + (match.body.length > start + 130 ? "…" : "");
				link.append(heading, snippet);
				results.append(link);
			}
		}
		input.addEventListener("input", render);
		input.addEventListener("keydown", event => {
			if (event.key === "Enter") results.querySelector("a")?.click();
		});
		document.addEventListener("keydown", event => {
			if (!(event.ctrlKey || event.metaKey) || event.key.toLowerCase() !== "k") return;
			event.preventDefault();
			if (input.getBoundingClientRect().right <= 0) document.querySelector(".sidebar-toggle").click();
			input.focus();
			input.select();
		});
		Promise.allSettled([...paths].map(sections)).then(pages => {
			incomplete = pages.some(page => page.status === "rejected");
			index = pages.flatMap(page => page.value || []);
			render();
		});
	});
}
