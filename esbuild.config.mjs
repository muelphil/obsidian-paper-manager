import esbuild from "esbuild";
import { builtinModules } from "node:module";
import { copyFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

const prod = process.argv[2] === "production";
const pluginId = JSON.parse(readFileSync("manifest.json", "utf8")).id;

// Vaults that receive a copy of the build. Extra vaults (e.g. a real vault) can be
// listed one per line in the git-ignored file `install-targets.local`.
const targets = ["test-vault"];
if (existsSync("install-targets.local")) {
	for (const line of readFileSync("install-targets.local", "utf8").split(/\r?\n/)) {
		if (line.trim() && !line.startsWith("#")) targets.push(line.trim());
	}
}

function install() {
	for (const vault of targets) {
		if (!existsSync(join(vault, ".obsidian"))) {
			console.warn(`[install] skipped, not a vault: ${vault}`);
			continue;
		}
		const dir = join(vault, ".obsidian", "plugins", pluginId);
		mkdirSync(dir, { recursive: true });
		for (const file of ["main.js", "manifest.json", "styles.css"]) {
			copyFileSync(file, join(dir, file));
		}
		console.log(`[install] ${dir}`);
	}
}

const context = await esbuild.context({
	entryPoints: ["src/main.ts"],
	bundle: true,
	external: ["obsidian", "electron", "@codemirror/*", "@lezer/*", ...builtinModules],
	format: "cjs",
	// Obsidian resolves desktop modules through its CommonJS loader. Native import()
	// in the renderer cannot resolve Node built-ins such as the MCP server's http.
	supported: { "dynamic-import": false },
	target: "es2020",
	logLevel: "info",
	sourcemap: prod ? false : "inline",
	treeShaking: true,
	minify: prod,
	outfile: "main.js",
	plugins: [
		{
			name: "install-into-vaults",
			setup(build) {
				build.onEnd((result) => {
					if (result.errors.length === 0) install();
				});
			},
		},
	],
});

if (prod) {
	await context.rebuild();
	process.exit(0);
} else {
	await context.watch();
}
