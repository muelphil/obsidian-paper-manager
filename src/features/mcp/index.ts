/**
 * Feature 7: MCP server. Lets MCP clients (Claude Desktop / Claude Code, Cursor, other agents)
 * search, read, tag, update and import papers in the vault.
 *
 * Transport: Streamable HTTP without sessions or SSE — every request is a JSON-RPC POST to
 * http://127.0.0.1:<port>/mcp answered with JSON. Desktop only (uses Node's http module).
 * Bound to 127.0.0.1; requests from web pages (Origin header other than localhost) are refused;
 * an optional bearer token comes from Obsidian's secret storage.
 */
import { Notice, Platform } from "obsidian";
import type PaperManagerPlugin from "../../main";
import { buildTools } from "./tools";

const PROTOCOL_VERSION = "2025-06-18";

interface RpcRequest {
	jsonrpc: "2.0";
	id?: string | number | null;
	method: string;
	params?: Record<string, unknown>;
}

export class McpServer {
	private server: import("http").Server | null = null;
	private generation = 0;
	private activeSecret = "";

	constructor(private plugin: PaperManagerPlugin) {}

	get running(): boolean {
		return !!this.server?.listening;
	}

	get activePort(): number | undefined {
		const address = this.server?.address();
		return address && typeof address !== "string" ? address.port : undefined;
	}

	get pending(): boolean {
		const { port, tokenSecret } = this.plugin.settings.mcp;
		return this.running && (port !== this.activePort || tokenSecret !== this.activeSecret);
	}

	async handle(request: RpcRequest): Promise<unknown> {
		const reply = (result: unknown) => ({ jsonrpc: "2.0", id: request.id ?? null, result });
		const fail = (code: number, message: string) => ({ jsonrpc: "2.0", id: request.id ?? null, error: { code, message } });
		const isNotification = request.id === undefined;
		switch (request.method) {
			case "initialize":
				return reply({
					protocolVersion: PROTOCOL_VERSION,
					capabilities: { tools: {} },
					serverInfo: { name: "obsidian-paper-manager", version: this.plugin.manifest.version },
					instructions:
						"Tools for the user's paper library in Obsidian. Use search_papers / list_tags before changing anything; reuse existing tags; write summaries with write_paper_content.",
				});
			case "ping":
				return reply({});
			case "tools/list":
				return reply({
					tools: buildTools(this.plugin).map(({ name, description, inputSchema }) => ({ name, description, inputSchema })),
				});
			case "tools/call": {
				const name = typeof request.params?.name === "string" ? request.params.name : "";
				const tool = buildTools(this.plugin).find((t) => t.name === name);
				if (!tool) return fail(-32602, `Unknown tool: ${name}`);
				try {
					const data = await tool.run((request.params?.arguments as Record<string, unknown>) ?? {});
					return reply({ content: [{ type: "text", text: JSON.stringify(data, null, 1) }] });
				} catch (e) {
					return reply({ content: [{ type: "text", text: e instanceof Error ? e.message : String(e) }], isError: true });
				}
			}
			default:
				return isNotification ? null : fail(-32601, `Method not found: ${request.method}`);
		}
	}

	async start(): Promise<void> {
		if (!Platform.isDesktop || !Platform.isDesktopApp || this.server) return;
		const generation = ++this.generation;
		await import("http").then((http) => {
			// A restart or plugin unload can happen while the module is loading.
			if (generation === this.generation) return this.listen(http);
		}).catch((e: unknown) => {
			if (generation === this.generation) new Notice(`Could not start MCP server: ${e instanceof Error ? e.message : String(e)}`);
		});
	}

	private listen(http: typeof import("http")): Promise<void> {
		const { port, tokenSecret } = this.plugin.settings.mcp;
		const server = http.createServer((req, res) => {
			const send = (status: number, body?: unknown) => {
				res.writeHead(status, { "Content-Type": "application/json" });
				res.end(body === undefined ? "" : JSON.stringify(body));
			};
			const origin = req.headers.origin;
			if (origin && !/^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin)) return send(403, { error: "origin not allowed" });
			if (!req.url?.startsWith("/mcp")) return send(404, { error: "not found; use /mcp" });
			if (req.method !== "POST") {
				res.writeHead(405, { Allow: "POST" });
				return res.end();
			}
			const token = tokenSecret ? this.plugin.app.secretStorage.getSecret(tokenSecret) : null;
			if (tokenSecret && !token) return send(401, { error: "configured token unavailable" });
			if (token && req.headers.authorization !== `Bearer ${token}`) return send(401, { error: "missing or wrong bearer token" });
			let body = "";
			req.on("data", (chunk: Buffer) => {
				body += chunk.toString("utf8");
				if (body.length > 5_000_000) req.destroy();
			});
			const answer = async () => {
				let parsed: RpcRequest | RpcRequest[];
				try {
					parsed = JSON.parse(body) as RpcRequest | RpcRequest[];
				} catch {
					return send(400, { jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } });
				}
				const requests = Array.isArray(parsed) ? parsed : [parsed];
				const replies = (await Promise.all(requests.map((r) => this.handle(r)))).filter((r) => r !== null);
				if (replies.length === 0) return send(202);
				send(200, Array.isArray(parsed) ? replies : replies[0]);
			};
			req.on("end", () => void answer());
		});
		server.on("error", (e: Error) => {
			if (this.server !== server) return;
			console.error("Paper Manager++: MCP server error", e);
			new Notice(`Paper Manager++ MCP server: ${e.message}`);
			this.server = null;
		});
		this.server = server;
		this.activeSecret = tokenSecret;
		return new Promise((resolve) => {
			server.once("error", () => resolve());
			server.once("close", () => resolve());
			server.listen(port, "127.0.0.1", resolve);
		});
	}

	stop(): void {
		this.generation++;
		this.server?.close();
		this.server = null;
	}

	async restart(): Promise<void> {
		this.stop();
		if (this.plugin.settings.mcp.enabled) await this.start();
	}
}

export function registerMcp(plugin: PaperManagerPlugin): McpServer {
	const server = new McpServer(plugin);
	if (plugin.settings.mcp.enabled) plugin.app.workspace.onLayoutReady(() => void server.start());
	plugin.register(() => server.stop());
	return server;
}
