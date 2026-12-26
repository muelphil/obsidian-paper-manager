import { test } from "./vault.mjs";

test(async function resumeDraft({ p, v, root, q, until, check, close, wait }) {
	// Generate a one-page fixture locally. pdf.js can recover cross references.
	const stream = "BT /F1 8 Tf 10 750 Td " + "(Synthetic paper content to exercise extraction and review.) Tj 0 -12 Td ".repeat(20) + "ET";
	const body = [
		"<< /Type /Catalog /Pages 2 0 R >>",
		"<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
		"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>",
		"<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
		"<< /Length " + stream.length + " >>\nstream\n" + stream + "\nendstream",
	].map((s, i) => (i + 1) + " 0 obj\n" + s + "\nendobj\n").join("");
	const pdf = await v.create(root + "/Source.pdf", "%PDF-1.4\n" + body + "trailer\n<< /Size 6 /Root 1 0 R >>\n%%EOF");
	const note = await v.create(root + "/Paper.md", "---\ntags: [" + root + "]\npdf: '[[" + pdf.path + "]]'\n---\nExisting notes");
	await until(() => app.metadataCache.getFileCache(note)?.frontmatter);
	const server = window.require("http").createServer((req, res) => {
		req.resume();
		res.writeHead(200, { "Content-Type": "text/event-stream" });
		const delta = { content: "A synthetic draft" };
		res.end("data: " + JSON.stringify({ choices: [{ delta, finish_reason: "stop" }] }) + "\n\ndata: [DONE]\n\n");
	});
	try {
		await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
		p.settings.llm.endpoints = [{ id: "local", baseUrl: "http://127.0.0.1:" + server.address().port, models: ["mock"] }];
		Object.assign(p.settings.summarizer, { model: "local::mock", promptPath: "", statusAfter: "" });
		p.runSummarize([note]);
		await until(() => q(".pm-review-preview") || q(".pm-job-summary")?.textContent.includes("failed"));
		check(q(".pm-review-preview"), q(".pm-job-summary")?.textContent);
		await close();
		if (q(".pm-job-modal")) await close();
		check(q(".pm-review-resume")?.textContent.includes("1 pending"), "Review available");
		q(".pm-review-resume").click();
		await until(() => q(".pm-review-preview")?.textContent.includes("synthetic draft"));
		[...document.querySelectorAll(".modal button")].find(b => b.textContent === "Append to note").click();
		await until(() => !q(".pm-review-resume"));
		check((await v.read(note)).includes("Existing notes\n\nA synthetic draft"), "Appended after resuming");
	} finally {
		server.close();
		if (q(".pm-job-modal")) await close();
		await wait(200);
	}
});

test(async function queueSummaries({ p, v, root, q, until, check, close, wait }) {
	const stream = "BT /F1 8 Tf 10 750 Td " + "(Synthetic paper content to exercise the summary queue.) Tj 0 -12 Td ".repeat(20) + "ET";
	const body = [
		"<< /Type /Catalog /Pages 2 0 R >>",
		"<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
		"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>",
		"<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
		"<< /Length " + stream.length + " >>\nstream\n" + stream + "\nendstream",
	].map((s, i) => (i + 1) + " 0 obj\n" + s + "\nendobj\n").join("");
	const pdf = await v.create(root + "/Source.pdf", "%PDF-1.4\n" + body + "trailer\n<< /Size 6 /Root 1 0 R >>\n%%EOF");
	const notes = [];
	for (const name of ["A", "B", "C"]) notes.push(await v.create(root + "/" + name + ".md", "---\ntags: [" + root + "]\npdf: '[[" + pdf.path + "]]'\n---\n"));
	await until(() => notes.every(n => app.metadataCache.getFileCache(n)?.frontmatter));
	// Requests stay open until the test answers them.
	const waiting = [];
	const server = window.require("http").createServer((req, res) => { req.resume(); waiting.push(res); });
	const answer = () => {
		const res = waiting.shift();
		res.writeHead(200, { "Content-Type": "text/event-stream" });
		res.end("data: " + JSON.stringify({ choices: [{ delta: { content: "Queued summary" }, finish_reason: "stop" }] }) + "\n\ndata: [DONE]\n\n");
	};
	try {
		await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
		p.settings.llm.endpoints = [{ id: "local", baseUrl: "http://127.0.0.1:" + server.address().port, models: ["mock"] }];
		Object.assign(p.settings.summarizer, { model: "local::mock", promptPath: "", statusAfter: "", maxParallel: 2 });
		p.runSummarize([notes[0]]);
		const job = p.jobs.running;
		await until(() => waiting.length === 1);
		await close();
		p.runSummarize([notes[1]]);
		await until(() => waiting.length === 2);
		p.runSummarize([notes[1], notes[2]]);
		await wait(500);
		check(p.jobs.running === job && job.items.length === 3, "Same job, no duplicate");
		check(waiting.length === 2 && job.items[2].state === "pending", "Limit respected");
		answer();
		await until(() => job.items[2].state === "running" && waiting.length === 2);
		answer();
		answer();
		await until(() => job.finished);
		check(job.items.every(i => i.state === "done"), "All written");
		for (const n of notes) check((await v.read(n)).includes("Queued summary"), "Summary in " + n.path);
	} finally {
		p.jobs.running?.stop();
		server.closeAllConnections();
		server.close();
		if (q(".pm-job-modal")) await close();
		await wait(200);
	}
});

test(async function tagReview({ p, v, root, q, until, check, close }) {
	const note = await v.create(root + "/A.md", "---\ntags: [" + root + "]\n---\n");
	await until(() => app.metadataCache.getFileCache(note)?.frontmatter);
	const server = window.require("http").createServer((req, res) => {
		req.resume();
		res.writeHead(200, { "Content-Type": "text/event-stream" });
		const delta = { content: JSON.stringify({ tags: ["new_tag"] }) };
		res.end("data: " + JSON.stringify({ choices: [{ delta, finish_reason: "stop" }] }) + "\n\ndata: [DONE]\n\n");
	});
	try {
		await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
		p.settings.llm.endpoints = [{ id: "local", baseUrl: "http://127.0.0.1:" + server.address().port, models: ["mock"] }];
		p.settings.llm.taskModel = "local::mock";
		p.runSuggestTags([note]);
		await until(() => q(".pm-tag-choices input"));
		const modal = q(".pm-tag-choices").closest(".modal");
		const add = modal.querySelector("button.mod-cta");
		const skip = [...modal.querySelectorAll("button")].find(b => b.textContent === "Skip");
		check(!add.disabled, "Add enabled");
		q(".pm-tag-choices input").click();
		check(add.disabled && !skip.disabled, "Empty tag selection");
		skip.click();
		await until(() => !q(".pm-tag-choices"));
		check(!(await v.read(note)).includes("new_tag"), "Skipped");
	} finally {
		server.close();
		if (q(".pm-job-modal")) await close();
	}
});
