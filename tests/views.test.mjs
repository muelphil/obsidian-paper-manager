import { test } from "./vault.mjs";

test(async function tables({ p, v, root, check, until, wait }) {
	const leaves = [];
	const orig = p.embeddings;
	const getLeaves = app.workspace.getLeavesOfType;
	try {
		const note = await v.create(root + "/A.md", "---\ntags: [" + root + ",alpha_tag]\ntitle: First\n---");
		await v.create(root + "/B.md", "---\ntags: [" + root + ",beta]\ntitle: Second\n---");
		let finish;
		p.embeddings = Object.create(orig, {
			configured: { value: true },
			search: { value: () => new Promise(resolve => { finish = resolve; }) },
		});
		for (const name of ["One", "Two"]) {
			const leaf = app.workspace.getLeaf("tab");
			leaves.push(leaf);
			await leaf.openFile(await v.create(root + "/" + name + ".base", "filters:\n  and:\n    - file.ext == 'md' && file.inFolder('" + root + "')\nviews:\n  - type: paper-manager-table\n    name: Test\n    order:\n      - tags\n"));
			await until(() => leaf.view.containerEl.querySelectorAll(".pm-view tbody tr").length === 2);
		}
		// Tables already open in the vault must not receive the test's filters.
		app.workspace.getLeavesOfType = type => type === "bases" ? leaves : getLeaves.call(app.workspace, type);
		await p.showPapersWithTag("alpha_tag");
		await wait(400);
		const roots = leaves.map(l => l.view.containerEl);
		const active = roots.filter(r => r.querySelector(".pm-active-filters button"));
		check(active.length === 1 && active[0].querySelector(".pm-pill").innerText.includes("alpha tag"), "Only target filtered, readable tag");
		const find = s => active[0].querySelector(s);
		await p.selectInTable([note]);
		await until(() => find(".pm-selection-bar"));
		check(roots.filter(r => r.querySelector(".pm-selection-bar")).length === 1, "Only target selected");
		const input = find(".pm-search-input");
		const type = text => { input.value = text; input.dispatchEvent(new Event("input")); };
		type("Second");
		check(!find(".pm-selection-bar") && find(".pm-selection-footer").innerText.includes("excluded"), "No hidden actions");
		type("");
		find(".pm-search-mode").click();
		type("pending");
		input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter" }));
		find(".pm-clear").click();
		finish([{ file: note, score: 1 }]);
		await wait(300);
		check(!input.value && active[0].querySelectorAll(".pm-view tbody tr").length === 2, "Discard stale results");
	} finally {
		p.embeddings = orig;
		delete app.workspace.getLeavesOfType;
		for (const leaf of leaves) leaf.detach();
	}
});

test(async function settings({ p, check, until, wait }) {
	const tab = p.settingTab;
	const previous = tab.activeTab;
	const m = p.settings.mcp;
	check(!p.mcp.running && !m.enabled, "Test server must be inactive");
	try {
		m.port = 0;
		m.tokenSecret = "";
		m.enabled = true;
		await p.mcp.start();
		const port = p.mcp.activePort;
		m.port = port;
		app.setting.open();
		app.setting.openTabById(p.manifest.id);
		const rootEl = tab.containerEl;
		await until(() => rootEl.querySelector(".pm-status-name"));
		await wait(400);
		const change = (el, value) => { el.value = value; el.dispatchEvent(new Event("change")); };
		for (const cls of [".pm-status-name", ".pm-status-char"]) {
			const [a,b] = rootEl.querySelectorAll(cls);
			const value = b.value;
			change(b, a.value);
			check(b.value === value && rootEl.querySelector(".pm-status-feedback").textContent, "Revert duplicate " + cls);
		}
		const pane = rootEl.querySelector('.pm-settings-pane[data-tab="integrations"]');
		const field = [...pane.querySelectorAll("input")].find(el => el.value === String(port));
		const next = port === 35551 ? 35552 : 35551;
		change(field, String(next));
		const shows = number => [...pane.querySelectorAll("pre")].every(el => el.textContent.includes(":" + number + "/mcp"));
		check(p.mcp.pending && pane.textContent.includes("Changes pending") && shows(port), "Only running address shown");
		[...pane.querySelectorAll("button")].find(b => b.textContent === "Restart server").click();
		await until(() => p.mcp.activePort === next && shows(next));
		check(!p.mcp.pending && !pane.textContent.includes("Changes pending"), "Restart updates snippets");
	} finally {
		p.mcp.stop();
		app.setting.close();
		tab.activeTab = previous;
		await until(() => !tab.containerEl.isConnected);
	}
});

test(async function collections({ p, v, root, check, until, wait }) {
	p.settings.paperSubfolders = [root];
	for (const path of ["A/Reading", "B/Reading"]) await v.createFolder(root + "/" + path);
	for (const path of ["Root", "A/Reading/One", "B/Reading/Two"]) {
		await v.create(root + "/" + path + ".md", "---\ntags: [" + root + "]\n---\n");
	}
	const leaf = app.workspace.getLeaf("tab");
	try {
		await leaf.openFile(await v.create(root + "/Groups.base", "filters:\n  and:\n    - file.ext == 'md' && file.inFolder('" + root + "')\nviews:\n  - type: paper-manager-table\n    name: Test\n"));
		const rows = () => leaf.view.containerEl.querySelectorAll(".pm-view tbody tr");
		await until(() => rows().length === 3);
		const choices = [...leaf.view.containerEl.querySelectorAll(".pm-collection")];
		for (const name of ["A/Reading", "B/Reading"]) check(choices.some(b => b.textContent === name), "Distinct folder " + name);
		choices.find(b => b.textContent.includes("top level")).click();
		await until(() => rows().length === 1 && rows()[0].textContent.includes("Root"));
		await wait(1000);
	} finally {
		leaf.detach();
	}
});

test(async function panelState({ p, v, root, check, until, wait }) {
	const old = p.embeddings;
	const panel = app.workspace.getLeaf("tab");
	let search, editor;
	try {
		let finish;
		p.embeddings = Object.create(old, {
			configured: { value: true },
			search: { value: () => new Promise(resolve => { finish = resolve; }) },
		});
		const paper = await v.create(root + "/A.md", "---\ntags: [" + root + "]\n---\n");
		const link = "[[" + paper.path + "]]";
		const one = await v.create(root + "/One.md", link);
		const two = await v.create(root + "/Two.md", "Other " + link);
		await until(() => app.metadataCache.resolvedLinks[two.path]?.[paper.path]);
		await panel.setViewState({ type: "paper-manager-linked", active: true });
		search = app.workspace.getLeaf("tab");
		await search.setViewState({ type: "paper-manager-collections", active: true });
		const get = s => search.view.containerEl.querySelector(s);
		get(".pm-search-mode").click();
		const input = get(".pm-search-input");
		input.value = "pending";
		input.dispatchEvent(new Event("input"));
		input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter" }));
		input.value = "";
		input.dispatchEvent(new Event("input"));
		finish([{ file: paper }]);
		await wait(200);
		check(!get(".pm-panel-list .pm-panel-caption"), "Discard panel search");
		editor = app.workspace.getLeaf("tab");
		await editor.openFile(one, { active: true });
		await until(() => panel.view.containerEl.querySelector(".pm-panel-paper"));
		p.events.trigger("editor-selection", one.path, link);
		const selected = () => panel.view.containerEl.querySelector(".is-highlighted");
		check(selected(), "Highlighted");
		await editor.openFile(two, { active: true });
		check(!selected() && !panel.view.containerEl.textContent.includes("Select 1 highlighted"), "No old selection");
	} finally {
		p.embeddings = old;
		for (const leaf of [panel, search, editor]) leaf?.detach();
	}
});

test(async function shortCitation({ p, v, root, check, until }) {
	p.settings.pdf.citationHover = true;
	const note = await v.create(root + "/A.md", "---\ntags: [" + root + "]\ntitle: UX\ndoi: 10.1234/abc\n---\n");
	await until(() => app.metadataCache.getFileCache(note)?.frontmatter);
	const pop = document.body.createDiv({ cls: "pdf-plus-bib-popover", text: "Smith (2024). UX. doi:10.1234/abc." });
	try {
		await until(() => pop.querySelector(".pm-cite-actions"));
		check(pop.textContent.includes("Open note") && !pop.textContent.includes("Note + PDF"), "DOI match without PDF");
	} finally {
		pop.remove();
	}
});
