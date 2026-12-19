// Run after npm run build. Requires the Obsidian CLI and the repository's test-vault.
import { execFileSync } from "node:child_process";
import { realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { transformSync } from "esbuild";

const vault = realpathSync(fileURLToPath(new URL("../test-vault", import.meta.url)));
const cli = process.env.OBSIDIAN_CLI || "obsidian" + (process.platform === "win32" ? ".com" : "");

async function fixture(expected, run) {
	const v = app.vault;
	const p = app.plugins.plugins["paper-manager-plus"];
	const q = selector => document.querySelector(selector);
	const check = (ok, message) => { if (!ok) throw Error(message); };
	check(v.adapter.basePath === expected && !p.jobs.running && !q(".modal"), "Wrong vault or vault busy");
	const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
	const until = async fn => {
		for (let i = 0; i < 80; i++) {
			if (fn()) return;
			await wait(100);
		}
		throw Error("Timed out waiting for " + fn);
	};
	const close = async () => {
		document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", code: "Escape", bubbles: true }));
		await wait(250);
	};
	const root = "ImportTest" + Date.now();
	const folder = await v.createFolder(root);
	const original = p.settings;
	const save = p.saveSettings;
	try {
		// Isolate collections and PDF moves from the test library. Never persist these overrides.
		p.settings = structuredClone(original);
		p.settings.paperTag = root;
		p.settings.pinnedCollections = [];
		p.settings.paperSubfolders = ["Papers"];
		Object.assign(p.settings.import, { noteFolder: "", pdfFolder: root + "/Shared", pdfBesideNote: false, downloadPdf: false, fileName: "{{ title }}", templatePath: "" });
		p.saveSettings = async () => {};
		await run({ p, v, root, q, wait, until, close, check });
		return "Import test passed";
	} finally {
		if (q(".pm-import-modal")) await close();
		p.settings = original;
		p.saveSettings = save;
		if (folder.path === root) await v.delete(folder, true);
	}
}

function test(run) {
	const code = transformSync("(" + fixture.toString() + ")(" + JSON.stringify(vault) + "," + run.toString() + ")", { minify: true }).code.trim();
	const out = execFileSync(cli, ["vault=test-vault", "eval", "code=" + code], { encoding: "utf8", timeout: 60000 });
	if (!out.includes("Import test passed")) throw Error(run.name + " failed: " + out);
	console.log(run.name, "passed");
}

test(async function input({ p, v, root, q, wait, until, close, check }) {
	for (let i = 0; i < 5; i++) {
		const path = root + "/Group" + i;
		await v.createFolder(path);
		p.settings.pinnedCollections.push(path);
	}
	p.runImport({ folder: root + "/Group3" });
	const modal = q(".pm-import-modal");
	check(!modal.innerText.includes("Recognized") && !modal.innerText.includes("Download PDFs"), "Verbose input");
	check(modal.querySelectorAll(".pm-collection").length === 6 && modal.querySelector(".pm-collection.is-active").innerText === "Group3", "Five buttons and add");
	check(modal.querySelector(".pm-import-buttons button").disabled, "Empty input");
	modal.querySelector(".pm-collection-add").click();
	await wait(200);
	const prompt = document.querySelectorAll(".modal").item(1);
	const input = prompt.querySelector("input");
	input.value = root + "/New";
	input.dispatchEvent(new Event("input"));
	prompt.querySelector(".mod-cta").click();
	await until(() => modal.querySelector(".pm-collection-dropdown"));
	check(modal.querySelector(".pm-collection-dropdown").innerText === "New", "Sixth collection selected");
	const mode = modal.querySelector("select");
	mode.value = "bibtex";
	mode.dispatchEvent(new Event("change"));
	const area = modal.querySelector("textarea");
	area.value = "@misc{unresolved, year={2026}}";
	area.dispatchEvent(new Event("input"));
	modal.querySelector(".pm-import-buttons button").click();
	await until(() => q(".pm-import-table"));
	check(modal.querySelector("th input").disabled && modal.querySelector("td input").disabled, "Lookup failure");
	check(modal.querySelector(".pm-import-buttons button:last-child").disabled, "Empty selection");
	await close();
});

test(async function selection({ p, v, root, q, until, close, check }) {
	const pdf = await v.create(root + "/Full.pdf", "%PDF-1.4");
	const full = await v.create(root + "/Full.md", "---\npdf: '[[" + pdf.path + "]]'\n---\n");
	const missing = await v.create(root + "/Missing.md", "");
	await until(() => app.metadataCache.getFileCache(full)?.frontmatter);
	const row = (existing, state = "exists") => ({ input: state, state, selected: !existing, existing, meta: { title: state, authors: [], date: "" } });
	const box = () => [...document.querySelectorAll(".pm-import-table input")];
	const action = () => q(".pm-import-buttons button:last-child");
	p.runImport({ candidates: [row(missing), row(full), row(null, "new"), row(null, "error"), { state: "notfound", input: "missing" }] });
	const [all, first, complete, fresh, error, absent] = box();
	check(all.checked && first.checked && fresh.checked && !first.disabled, "Eligible rows");
	check(complete.disabled && error.disabled && absent.disabled, "Locked rows");
	first.click();
	check(all.indeterminate, "Partial selection");
	all.click();
	all.click();
	check(action().disabled && !action().classList.contains("mod-cta") && !fresh.checked && !first.checked, "Disabled action");
	first.click();
	check(action().innerText === "Add 1 missing PDF", "PDF action");
	action().click();
	check(q(".pm-import-step.is-active").innerText.includes("PDFs"), "Direct PDF step");
	q(".pm-import-buttons button").click();
	check(box()[0].indeterminate && !box()[3].checked, "Back preserved selection");
	await close();
	p.runImport({ candidates: [row(full)] });
	check(box()[0].disabled && action().disabled, "Complete only");
	await close();
	p.runImport({ candidates: [row(missing)] });
	check(box()[0].checked && !box()[0].disabled, "Single missing PDF");
});

test(async function previewAndMissingPdfs({ p, v, root, q, until, check }) {
	p.settings.import.downloadPdf = true;
	const row = title => ({
		input: title, state: "new", selected: true,
		meta: { title, authors: ["Tester"], date: "2025", arxivId: "", doi: "", url: "", pdfUrl: "", venue: "", abstract: "Example abstract", provider: "test" },
	});
	const local = { ...row("Local"), localPdf: { name: "Local.pdf", data: new TextEncoder().encode("%PDF-1.4").buffer } };
	p.runImport({ folder: root, candidates: [local, row("Missing")] });
	q(".pm-import-expand").click();
	const border = getComputedStyle(q(".pm-import-abstract"));
	check(border.borderTopLeftRadius === "0px" && border.borderBottomLeftRadius === "0px", "Abstract corners");
	for (const cell of [q(".pm-import-source"), q(".pm-import-badge").parentElement]) {
		const style = getComputedStyle(cell);
		check(style.verticalAlign === "middle" && style.textAlign === "left", "Source/status alignment");
	}
	const action = () => q(".pm-import-buttons .mod-cta");
	action().click();
	await until(() => action()?.innerText === "Add 1 missing PDF");
	action().click();
	check(q(".pm-import-table tbody").innerText.includes("Missing") && !q(".pm-import-table tbody").innerText.includes("Local"), "Only missing PDFs");
	const hint = q(".pm-import-buttons").previousElementSibling;
	check(hint.innerText.includes("downloaded automatically"), "Download explanation");
	const pdf = await v.create(root + "/Shared/Missing.pdf", "%PDF-1.4");
	const paper = v.getFileByPath(root + "/Papers/Missing.md");
	await app.fileManager.processFrontMatter(paper, fm => { fm.pdf = "[[" + pdf.path + "]]"; });
	await until(() => q(".pm-pdf-ok") && !hint.offsetHeight);
	q(".pm-import-buttons button").click();
	check(action().innerText === "Done", "Back should reflect attachment");
	action().click();
});

test(async function writePapers({ p, v, root, q, until, check }) {
	const candidate = title => ({
		input: title, state: "new", selected: true,
		meta: { title, authors: ["Tester"], date: "2025", arxivId: "", doi: "", url: "", pdfUrl: "", venue: "", abstract: "", provider: "test" },
		localPdf: { name: title + ".pdf", data: new TextEncoder().encode("%PDF-1.4").buffer },
	});
	for (const beside of [false, true]) {
		const folder = root + (beside ? "/Local" : "/Common");
		p.settings.import.pdfBesideNote = beside;
		const names = ["Example", "Another"].map(n => n + (beside ? " A" : " B"));
		p.runImport({ folder, candidates: names.map(candidate) });
		q(".pm-import-buttons .mod-cta").click();
		await until(() => !p.jobs.running);
		check(!q(".pm-import-buttons").innerText.includes("missing PDF"), "Incorrect missing PDF count");
		for (const name of names) {
			const paper = v.getFileByPath(folder + "/Papers/" + name + ".md");
			const pdf = (beside ? folder + "/Papers" : root + "/Shared") + "/" + name + ".pdf";
			check(paper && v.getFileByPath(pdf) && (await v.read(paper)).includes("[[" + pdf + "]]"), "Import destinations");
		}
		q(".pm-import-buttons button:nth-child(2)").click();
		await until(() => !q(".pm-import-modal"));
	}
});

test(async function latePdfLink({ p, v, root, q, until, check }) {
	const candidate = title => ({
		input: title, state: "new", selected: true,
		meta: { title, authors: [], date: "2025", arxivId: "", doi: "", url: "", pdfUrl: "", venue: "", abstract: "", provider: "test" },
	});
	p.runImport({ folder: root, candidates: [candidate("First"), candidate("Second")] });
	const action = () => q(".pm-import-buttons .mod-cta");
	action().click();
	await until(() => action()?.innerText === "Add 2 missing PDFs");
	action().click();
	check(q(".pm-import-buttons").previousElementSibling.innerText.includes("downloads are off"), "No download attempted");
	q(".pm-import-buttons button").click();
	for (const name of ["First", "Second"]) {
		const pdf = await v.create(root + "/" + name + ".pdf", "%PDF-1.4");
		const paper = v.getFileByPath(root + "/Papers/" + name + ".md");
		await app.fileManager.processFrontMatter(paper, fm => { fm.pdf = "[[" + pdf.path + "]]"; });
		const expected = name === "First" ? "Add 1 missing PDF" : "Done";
		await until(() => action()?.innerText === expected);
	}
	action().click();
});

test(async function noteMenu({ p, v, root, q, until, wait, check }) {
	p.settings.import.libraryProxy = "proxy.example.org";
	p.settings.noteBar = true;
	const pdf = await v.create(root + "/Test.pdf", "%PDF-1.4");
	const leaf = app.workspace.getLeaf("tab");
	try {
		for (const [name, hasPdf, metadata] of [["Full", true, true], ["Metadata", true, false], ["Missing", false, true]]) {
			const note = await v.create(root + "/" + name + ".md", [
				"---", "tags: [" + root + "]", "url: https://example.org", "date: 2025",
				hasPdf ? "pdf: '[[" + pdf.path + "]]'" : "", metadata ? "abstract: Summary" : "", "---", "Body",
			].join("\n"));
			await until(() => app.metadataCache.getFileCache(note)?.frontmatter);
			await leaf.openFile(note);
			const bar = () => leaf.view.containerEl.querySelector(".pm-note-bar");
			await until(() => bar()?.dataset.path === note.path);
			[...bar().querySelectorAll("button")].at(-1).click();
			await until(() => q(".menu")?.innerText.includes("Rewrite a section"));
			const menu = q(".menu").innerText;
			await wait(200);
			document.body.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
			await until(() => !q(".menu"));
			check(menu.includes("Find PDF") === (!hasPdf || !metadata), name + " metadata");
			check(menu.includes("institutional access") === !hasPdf, name + " access");
		}
	} finally {
		await leaf.view.save?.();
		leaf.detach();
	}
});

test(async function settingsSearch({ p, until, check }) {
	const tab = p.settingTab;
	if (typeof tab.update !== "function") return;
	const previous = tab.activeTab;
	try {
		app.setting.open();
		app.setting.openTabById(p.manifest.id);
		await until(() => [...tab.containerEl.querySelectorAll(".pm-settings-pane")].some(el => el.offsetWidth));
		const root = tab.containerEl;
		const doc = root.ownerDocument;
		const tabs = root.querySelectorAll(".pm-settings-tab");
		check(tabs.length === 6, "All settings sections");
		for (const button of tabs) {
			button.click();
			const visible = [...root.querySelectorAll(".pm-settings-pane")].filter(el => el.offsetWidth);
			check(visible.length === 1 && visible[0].dataset.tab === button.dataset.tab, "Switch settings sections");
		}
		const search = doc.querySelector(".mod-settings input[type=search]");
		search.focus();
		search.value = "PDF storage";
		search.dispatchEvent(new Event("input", { bubbles: true }));
		const hit = () => [...doc.querySelectorAll(".setting-search-result-item")].find(el => el.innerText.includes("Import & BibTeX"));
		await until(hit);
		hit().click();
		await until(() => tab.activeTab === "import" && tab.containerEl.innerText.includes("PDF storage"));
	} finally {
		app.setting.close();
		tab.activeTab = previous;
		await until(() => !tab.containerEl.isConnected);
	}
});

test(async function storage({ p, v, root, q, wait, until, check }) {
	await v.createFolder(root + "/Shared");
	const pdf = await v.create(root + "/Shared/Paper.pdf", "%PDF-1.4");
	const note = await v.create(root + "/Paper.md", "---\ntags: [" + root + "]\npdf: '[[" + pdf.path + "]]'\n---\nBody");
	const collision = await v.create(root + "/Paper.pdf", "keep");
	const fm = () => app.metadataCache.getFileCache(note)?.frontmatter;
	await until(() => fm()?.pdf);
	// Exercise the pre-1.13 fallback independently of a closed settings popout.
	const tab = Object.create(p.settingTab);
	tab.containerEl = document.createElement("div");
	for (const beside of [true, false]) {
		tab.display();
		const item = [...tab.containerEl.querySelectorAll(".setting-item")].find(el => el.querySelector(".setting-item-name")?.textContent === "PDF storage");
		item.querySelector("button").click();
		const select = q(".modal select");
		select.value = beside ? "note" : "shared";
		select.dispatchEvent(new Event("change"));
		const apply = q(".modal .mod-cta");
		check(apply.innerText === "Apply and move 1 PDF", "Expected one PDF");
		apply.click();
		const dest = root + (beside ? "" : "/Shared") + "/Paper 2.pdf";
		await until(() => {
			const prompt = q(".modal");
			if (prompt?.innerText.startsWith("Update links")) {
				const choice = beside ? "Just once" : "Do not update";
				[...prompt.querySelectorAll("button")].find(b => b.innerText === choice)?.click();
			}
			return pdf.path === dest && !!fm()?.pdf && app.metadataCache.getFirstLinkpathDest(fm().pdf.slice(2, -2), note.path) === pdf;
		});
		await wait(400);
		check((await v.read(note)).endsWith("Body") && (await v.read(collision)) === "keep", "Body and collision preserved");
	}
});
