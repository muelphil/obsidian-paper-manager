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
		p.settings.search.autoIndex = false;
		p.settings.bibtex.autoExport = false;
		p.settings.paperSubfolders = ["Papers"];
		Object.assign(p.settings.import, { noteFolder: "", pdfFolder: root + "/Shared", pdfBesideNote: false, downloadPdf: false, fileName: "{{ title }}", templatePath: "" });
		p.saveSettings = async () => {};
		await run({ p, v, root, q, wait, until, close, check });
		return "Vault test passed";
	} finally {
		if (q(".pm-import-modal")) await close();
		p.settings = original;
		p.saveSettings = save;
		if (folder.path === root) await v.delete(folder, true);
	}
}

export function test(run) {
	const code = transformSync("(" + fixture.toString() + ")(" + JSON.stringify(vault) + "," + run.toString() + ")", { minify: true }).code.trim();
	const out = execFileSync(cli, ["vault=test-vault", "eval", "code=" + code], { encoding: "utf8", timeout: 60000 });
	if (!out.includes("Vault test passed")) throw Error(run.name + " failed: " + out);
	console.log(run.name, "passed");
}
