import { test } from "./vault.mjs";

// Use a local streaming response. No prompt or vault data leaves the test machine.
test(async function addSection({ p, v, root, q, until, check, close }) {
	const note = await v.create(root + "/Paper.md", "---\ntags: [" + root + "]\n---\n## Methods\nA\n### Detail\nB\n\n## Results\nC");
	await until(() => app.metadataCache.getFileCache(note)?.headings?.length === 3);
	let prompt;
	const server = window.require("http").createServer((req, res) => {
		prompt = "";
		req.on("data", chunk => { prompt += chunk; });
		req.on("end", () => {
			res.writeHead(200, { "Content-Type": "text/event-stream" });
			const delta = { content: "## Example\n\nAn **example**." };
			res.end("data: " + JSON.stringify({ choices: [{ delta, finish_reason: "stop" }] }) + "\n\ndata: [DONE]\n\n");
		});
	});
	try {
		await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
		p.settings.llm.endpoints = [{ id: "local", baseUrl: "http://127.0.0.1:" + server.address().port, models: ["mock"] }];
		p.settings.llm.taskModel = "local::mock";
		const original = await v.read(note);
		const primary = () => q(".pm-section-editor .mod-cta");
		const preview = async () => {
			primary().click();
			await until(() => q(".pm-review-preview strong"));
		};
		p.runAddSection(note);
		const location = q(".pm-section-editor select");
		location.selectedIndex = 1;
		location.dispatchEvent(new Event("change"));
		await preview();
		check(prompt.includes("New heading: Example") && prompt.includes("## Methods"), "Heading and context");
		check(await v.read(note) === original, "Review must leave the note untouched");
		primary().click();
		await until(() => !q(".pm-section-editor"));
		const expected = original.replace("## Results", "## Example\n\nAn **example**.\n\n## Results");
		check(await v.read(note) === expected, "Preserve subsections, properties and following text");
		await until(() => app.metadataCache.getFileCache(note)?.headings?.length === 4);
		p.runAddSection(note);
		primary().click();
		await until(() => q(".pm-section-editor")?.innerText.includes("already exists"));
		const heading = q(".pm-section-editor input");
		heading.value = "## Discussion";
		heading.dispatchEvent(new Event("input"));
		await preview();
		await v.append(note, "\nA later edit");
		primary().click();
		await until(() => q(".pm-section-editor")?.innerText.includes("note changed"));
		check(await v.read(note) === expected + "\nA later edit", "Reject stale insertion");
		await close();
		p.runRewriteSection(note);
		await until(() => q(".suggestion-item"));
		q(".suggestion-item").click();
		await until(primary);
		await preview();
		const edited = (await v.read(note)).replace("## Methods\nA", "## Methods\nIntervening edit");
		await v.modify(note, edited);
		primary().click();
		await until(() => q(".pm-section-editor [role=alert]"));
		check(q(".pm-section-editor details")?.textContent.includes("Intervening edit"), "Show changed lines");
		check(await v.read(note) === edited && q(".pm-review-preview"), "Protect intervening edits and keep the draft visible");
		await close();
	} finally {
		server.close();
	}
});
