import { test } from "./vault.mjs";

test(async function safeBibliographies({ p, v, root, check, until, wait }) {
	// This command intentionally visits all collections, including old exports.
	check(!v.getFiles().some(f => f.extension === "bib"), "Use a test vault without existing bibliographies");
	const manual = await v.create(root + "/" + root + ".bib", "handwritten");
	const alt = manual.path.replace(".bib", ".paper-manager.bib");
	const paper = await v.create(root + "/A.md", "---\ntags: [" + root + "]\ntitle: First paper\n---\n");
	const run = () => app.commands.commands[p.manifest.id + ":write-bib-files"].callback();
	await until(() => app.metadataCache.getFileCache(paper)?.frontmatter);
	await run();
	check((await v.adapter.read(alt)).includes("First paper"), "Safe alternate path");
	await v.createFolder(root + "/Other");
	await v.rename(paper, root + "/Other/A.md");
	await wait(400);
	await run();
	check(!(await v.adapter.read(alt)).includes("First paper"), "Empty old bibliography");
	check((await v.adapter.read(root + "/Other/Other.bib")).includes("First paper"), "New export");
	check(await v.read(manual) === "handwritten", "User bibliography preserved");
});

test(async function invalidExport({ p, v, root, check, until, q }) {
	const paper = await v.create(root + "/A.md", "---\ntags: [" + root + "]\n---\n");
	await until(() => app.metadataCache.getFileCache(paper)?.frontmatter);
	p.settings.export.templates = [{ name: "broken", template: "{% if" }];
	p.runExport([paper]);
	await until(() => q(".pm-import-modal [role=alert]")?.textContent.includes("failed"));
	const buttons = [...document.querySelectorAll(".pm-import-modal .setting-item button")];
	check(!q(".pm-export-output").value && buttons.length === 2 && buttons.every(b => b.disabled), "No error text in output or active actions");
	const select = q(".pm-import-modal select");
	select.selectedIndex = 1;
	select.dispatchEvent(new Event("change"));
	await until(() => buttons.every(b => !b.disabled));
	check(q(".pm-export-output").value, "Recovered with a valid template");
});

test(async function checklist({ p, v, root, check, until, wait }) {
	const file = await v.create(root + "/Paper One.md", "---\ntags: [" + root + "]\nstatus: pending\n---\n");
	Object.assign(p.settings.checklist, { mode: "start", statusToCheckbox: true });
	p.settings.statuses = [{ name: "pending", char: " " }, { name: "done", char: "x" }];
	const task = "- [ ] [One](" + root + "/Paper%20One.md)";
	const wiki = "- [ ] [[" + file.path + "|One]]";
	const code = "\n~~~md\n" + wiki + "\n" + task + "\n~~~";
	const list = await v.create(root + "/Tasks.md", task + "\n" + wiki + code);
	await until(() => app.metadataCache.resolvedLinks[list.path]?.[file.path] === 2);
	await wait(300);
	await app.fileManager.processFrontMatter(file, fm => { fm.status = "done"; });
	await wait(1000);
	check(await v.read(list) === task.replace("[ ]", "[x]") + "\n" + wiki.replace("[ ]", "[x]") + code, "Both link formats, no code changes");
});

test(async function deleteReferences({ p, v, root, check, until, wait, q, close }) {
	const file = await v.create(root + "/Paper.md", "---\ntags: [" + root + "]\n---\n");
	const link = "[[" + file.path + "|Display]]";
	const code = "\n~~~\n" + link + "\n~~~";
	const list = await v.create(root + "/Links.md", link + "\n!" + link + code);
	const leaf = app.workspace.getLeaf("tab");
	try {
		await leaf.openFile(file);
		await until(() => app.metadataCache.resolvedLinks[list.path]?.[file.path] === 2);
		app.commands.executeCommandById(p.manifest.id + ":delete-paper");
		await until(() => q(".pm-delete-list"));
		check(q(".modal-content").innerText.includes("Embeds removed: 1"), "Preview separates embeds");
		q(".modal-content button.mod-cta").click();
		await until(() => !v.getFileByPath(root + "/Paper.md"));
		check(await v.read(list) === "Display\n" + code, "Preserved code and alias");
	} finally {
		if (q(".pm-delete-list")) await close();
		leaf.detach();
		await wait(150);
	}
});

test(async function pdfReplacement({ p, v, root, check, until, wait, q, close }) {
	const old = await v.create(root + "/Old.pdf", "%PDF-1.4");
	const note = await v.create(root + "/Paper.md", "---\ntags: [" + root + "]\npdf: '[[" + old.path + "]]'\n---\n");
	const fm = () => app.metadataCache.getFileCache(note)?.frontmatter;
	await until(() => fm());
	const drop = async () => {
		const dataTransfer = new DataTransfer();
		dataTransfer.items.add(new File(["%PDF-1.5"], "Other.pdf"));
		app.workspace.trigger("editor-drop", new DragEvent("drop", { dataTransfer, cancelable: true }), null, { file: note });
		await until(() => q(".modal-content")?.textContent.includes(old.path));
	};
	try {
		await drop();
		await close();
		check(!v.getFolderByPath(root + "/Shared") && fm().pdf.includes("Old.pdf"), "Cancelled without writes");
		await drop();
		[...document.querySelectorAll(".modal button")].find(b => b.textContent === "Keep both").click();
		await until(() => fm()?.additionalPDFs);
		check(fm().pdf.includes("Shared/Paper.pdf") && fm().additionalPDFs[0].includes("Old.pdf") && v.getFileByPath(old.path), "Both links retained");
	} finally {
		if (q(".modal")) await close();
		await wait(200);
	}
});

test(async function repeatedMentions({ p, v, root, check, until, wait, q, close }) {
	p.settings.llm.endpoints = [];
	const title = "The Most Useful Example Paper";
	const file = await v.create(root + "/Paper.md", "---\ntags: [" + root + "]\ntitle: " + title + "\ndoi: 10.1234/abc\n---\n");
	const quote = '"' + title + '"';
	const code = "\n~~~\n" + quote + "\n~~~";
	const url = "[Publisher](https://doi.org/10.1234/abc)";
	const list = await v.create(root + "/Links.md", "[[" + file.path + "|Linked]] and " + quote + " or " + quote + "\n" + url + code);
	const leaf = app.workspace.getLeaf("tab");
	try {
		await leaf.openFile(list);
		await until(() => app.metadataCache.resolvedLinks[list.path]?.[file.path] === 1);
		app.commands.executeCommandById(p.manifest.id + ":import-from-note");
		await until(() => q(".pm-import-table"));
		check((q(".pm-import-table").innerText.match(/Line 1/g) ?? []).length === 2, "Two proposed links on one line");
		q(".pm-import-buttons .mod-cta").click();
		await until(() => app.metadataCache.resolvedLinks[list.path]?.[file.path] === 4);
		check((await v.read(list)).includes(url), "External link preserved");
		check((await v.read(list)).endsWith(code), "Preserved fenced quote");
	} finally {
		if (q(".pm-import-modal")) await close();
		leaf.detach();
		await wait(150);
	}
});

test(async function citekeys({ p, v, root, until, wait, check, q }) {
	const createPaper = name => v.create(root + "/" + name + ".md", "---\ntags: [" + root + "]\nauthors: [Smith]\nyear: 2020\n---\n");
	const paper = await createPaper("Z");
	const fm = () => app.metadataCache.getFileCache(paper)?.frontmatter;
	await until(fm);
	const suggest = app.workspace.editorSuggest.suggests.find(s => s.plugin === p && s.mode === "cite");
	let text;
	const editor = { getRange: () => "", replaceRange: value => { text = value; }, setCursor: () => {} };
	const cite = () => suggest.cite({ editor, start: { line: 0, ch: 0 }, end: { line: 0, ch: 2 } }, paper);
	cite();
	const before = text;
	const pin = [...document.querySelectorAll(".notice button")].find(b => b.textContent === "Pin citekey");
	check(pin && before, "Pin offered");
	pin.click();
	await until(() => fm()?.citekey);
	const other = await createPaper("A");
	await until(() => app.metadataCache.getFileCache(other)?.frontmatter);
	text = "";
	cite();
	check(text === before, "Pinned citation stable");
	await app.fileManager.processFrontMatter(other, data => { data.citekey = fm().citekey; });
	await wait(500);
	text = "";
	cite();
	check(!text && [...document.querySelectorAll(".notice")].some(n => n.innerText.includes("Duplicate citekey")), "Reject ambiguous citation");
});

test(async function properties({ p, v, root, until, check, q, wait, close }) {
	p.settings.noteBar = true;
	const note = await v.create(root + "/A.md", "---\ntags: [" + root + "]\nreviewer: Pat\n---\n");
	const leaf = app.workspace.getLeaf("tab");
	try {
		await until(() => app.metadataCache.getFileCache(note)?.frontmatter);
		await leaf.openFile(note);
		const bar = () => leaf.view.containerEl.querySelector(".pm-note-bar");
		await until(() => bar()?.dataset.path === note.path);
		check(bar().innerText.includes("Attach PDF"), "Missing attachment action");
		[...bar().querySelectorAll("button")].at(-1).click();
		const item = () => [...document.querySelectorAll(".menu-item")].find(el => el.innerText.includes("Set a property"));
		await until(item);
		item().click();
		await until(() => q(".modal-content input"));
		const [name, field] = document.querySelectorAll(".modal-content input");
		const change = (el, value) => { el.value = value; el.dispatchEvent(new Event("input")); };
		change(name, "reviewer");
		field.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter" }));
		await wait(250);
		check(q(".modal-content .mod-cta")?.disabled && (await v.read(note)).includes("Pat"), "Blank cannot remove");
		change(field, "Lee");
		check(q(".modal-content").textContent.includes("Replaces 1"), "Preview");
		change(field, "");
		[...document.querySelectorAll(".modal-content button")].find(el => el.textContent.includes("Remove property")).click();
		await wait(500);
		check(!(await v.read(note)).includes("reviewer"), "Explicit removal");
	} finally {
		if (q(".modal")) await close();
		leaf.detach();
	}
});
