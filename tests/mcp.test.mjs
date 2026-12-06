// End-to-end test of the MCP server: run with `npm run test:mcp` while Obsidian is open on a vault
// with the plugin and its MCP server enabled (Settings → PDF & MCP).
//
// 1. Protocol: initialize, tools/list and read-only tool calls against the running server.
// 2. Model: if OPENAI_API_KEY and OPENAI_BASE_URL are set (any OpenAI-compatible endpoint), a model
//    gets the tools and must answer a question by calling them.
//
// Parts whose prerequisites are missing are skipped with a warning, not failed.
//
// Environment:
//   PM_MCP_URL        server URL (default http://127.0.0.1:27183/mcp)
//   PM_MCP_TOKEN      bearer token, if one is set in the plugin
//   OPENAI_API_KEY    key of the OpenAI-compatible endpoint (never printed)
//   OPENAI_BASE_URL   e.g. https://api.openai.com/v1
//   PM_TEST_MODEL     model id (default: OPENAI_MODEL, else the first model the endpoint lists)
//
// Only read-only tools are called; the test does not change the vault.

const MCP_URL = process.env.PM_MCP_URL ?? "http://127.0.0.1:27183/mcp";
const READ_ONLY = new Set(["search_papers", "get_paper", "get_paper_fulltext", "list_tags", "list_collections", "list_statuses", "get_block"]);

let failures = 0;
let warnings = 0;
const ok = (msg) => console.log(`  ok    ${msg}`);
const fail = (msg) => {
	failures++;
	console.log(`  FAIL  ${msg}`);
};
const warn = (msg) => {
	warnings++;
	console.log(`  WARN  ${msg}`);
};
const check = (cond, msg) => (cond ? ok(msg) : fail(msg));

let rpcId = 0;
async function rpc(method, params) {
	const headers = { "Content-Type": "application/json", Accept: "application/json, text/event-stream" };
	if (process.env.PM_MCP_TOKEN) headers.Authorization = `Bearer ${process.env.PM_MCP_TOKEN}`;
	const res = await fetch(MCP_URL, { method: "POST", headers, body: JSON.stringify({ jsonrpc: "2.0", id: ++rpcId, method, params }) });
	if (!res.ok) throw new Error(`HTTP ${res.status} for ${method}`);
	const body = await res.json();
	if (body.error) throw new Error(`${method}: ${body.error.message}`);
	return body.result;
}
const callTool = async (name, args) => {
	const result = await rpc("tools/call", { name, arguments: args });
	return { text: result.content?.map((c) => c.text).join("\n") ?? "", isError: !!result.isError };
};

async function protocolTests() {
	console.log(`MCP server at ${MCP_URL}`);
	let init;
	try {
		init = await rpc("initialize", { protocolVersion: "2025-03-26", capabilities: {}, clientInfo: { name: "pm-test", version: "1" } });
	} catch (e) {
		warn(`server not reachable (${e.message}); start Obsidian with the MCP server enabled. Skipping all MCP tests.`);
		return null;
	}
	check(init?.serverInfo?.name === "obsidian-paper-manager", `initialize → ${init?.serverInfo?.name} ${init?.serverInfo?.version}`);
	check(typeof init?.protocolVersion === "string", `protocol version ${init?.protocolVersion}`);

	const { tools } = await rpc("tools/list", {});
	check(Array.isArray(tools) && tools.length > 0, `tools/list → ${tools.length} tools`);
	for (const t of tools) check(t.name && t.description && t.inputSchema?.type === "object", `tool ${t.name} has description and object schema`);

	const statuses = await callTool("list_statuses", {});
	check(!statuses.isError && statuses.text.length > 0, "list_statuses answers");
	const tags = await callTool("list_tags", {});
	check(!tags.isError, "list_tags answers");
	const collections = await callTool("list_collections", {});
	check(!collections.isError, "list_collections answers");

	const search = await callTool("search_papers", {});
	check(!search.isError, "search_papers without a query answers");
	let papers = [];
	let total = 0;
	try {
		const data = JSON.parse(search.text);
		papers = data.papers ?? [];
		total = data.total ?? papers.length;
	} catch {
		fail("search_papers returns JSON");
	}
	if (papers.length === 0) warn("the vault has no papers; skipping get_paper");
	else {
		const first = papers[0];
		const id = first.path ?? first.file ?? first.id;
		const paper = await callTool("get_paper", { path: id });
		check(!paper.isError, `get_paper ${id}`);
	}

	const unknown = await rpc("tools/call", { name: "no_such_tool", arguments: {} }).then(
		() => false,
		(e) => /Unknown tool/.test(e.message),
	);
	check(unknown, "unknown tool is rejected");
	return { tools, papers, total };
}

async function modelTest({ tools, papers, total }) {
	const key = process.env.OPENAI_API_KEY;
	const base = process.env.OPENAI_BASE_URL?.replace(/\/+$/, "");
	console.log("\nModel driving the MCP tools");
	if (!key || !base) {
		warn("OPENAI_API_KEY / OPENAI_BASE_URL not set; skipping the model test.");
		return;
	}
	const headers = { "Content-Type": "application/json", Authorization: `Bearer ${key}` };
	let model = process.env.PM_TEST_MODEL ?? process.env.OPENAI_MODEL;
	if (!model) {
		const res = await fetch(`${base}/models`, { headers });
		if (!res.ok) return fail(`listing models failed: HTTP ${res.status}`);
		model = (await res.json()).data?.[0]?.id;
		if (!model) return fail("the endpoint lists no models; set PM_TEST_MODEL");
	}
	console.log(`  model ${model} at ${new URL(base).host}`);

	const functions = tools
		.filter((t) => READ_ONLY.has(t.name))
		.map((t) => ({ type: "function", function: { name: t.name, description: t.description, parameters: t.inputSchema } }));
	const messages = [
		{ role: "system", content: "You answer questions about the user's paper library. Always use the tools; never guess." },
		{ role: "user", content: "How many papers are in my library, and what is the title of one of them? Use search_papers." },
	];
	const called = [];
	for (let step = 0; step < 5; step++) {
		const res = await fetch(`${base}/chat/completions`, {
			method: "POST",
			headers,
			body: JSON.stringify({ model, messages, tools: functions, tool_choice: step === 0 ? "required" : "auto", temperature: 0 }),
		});
		if (!res.ok) return fail(`chat request failed: HTTP ${res.status} ${(await res.text()).slice(0, 200)}`);
		const msg = (await res.json()).choices?.[0]?.message;
		if (!msg) return fail("the model returned no message");
		messages.push(msg);
		if (!msg.tool_calls?.length) {
			check(called.length > 0, `model called tools: ${called.join(", ") || "none"}`);
			const answer = msg.content ?? "";
			check(answer.trim().length > 0, `model answered: ${answer.replace(/\s+/g, " ").slice(0, 160)}`);
			const titles = papers.map((p) => (p.title ?? "").toLowerCase()).filter(Boolean);
			check(answer.includes(String(total)), `the answer gives the paper count (${total})`);
			if (titles.length) check(titles.some((t) => answer.toLowerCase().includes(t.slice(0, 25))), "the answer names a paper from the library");
			return;
		}
		for (const tc of msg.tool_calls) {
			const name = tc.function.name;
			called.push(name);
			if (!READ_ONLY.has(name)) {
				fail(`model called a tool it was not offered: ${name}`);
				return;
			}
			let args = {};
			try {
				args = JSON.parse(tc.function.arguments || "{}");
			} catch {
				fail(`model sent invalid JSON arguments for ${name}`);
			}
			const result = await callTool(name, args);
			messages.push({ role: "tool", tool_call_id: tc.id, content: result.text.slice(0, 20000) });
		}
	}
	fail("the model did not finish within 5 steps");
}

const state = await protocolTests();
if (state) await modelTest(state);
console.log(`\n${failures} failed, ${warnings} warnings`);
process.exitCode = failures ? 1 : 0;
