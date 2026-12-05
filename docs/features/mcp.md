# MCP server

The MCP server lets AI assistants that support the
[Model Context Protocol](https://modelcontextprotocol.io) (Claude Desktop, Claude Code, Cursor, …) search,
read and edit your library. Desktop only.

## Enable it

1. Settings → PDF & MCP → **Enable MCP server**. It runs inside Obsidian at
   `http://127.0.0.1:27183/mcp` (port configurable), only reachable from this computer and only while
   Obsidian is open. Requests from web pages are refused.
2. Optional: set an **Access token**. Clients then must send `Authorization: Bearer <token>`.

## Connect a client

**Claude Code**

```bash
claude mcp add --transport http paper-manager http://127.0.0.1:27183/mcp
# with a token:
claude mcp add --transport http paper-manager http://127.0.0.1:27183/mcp --header "Authorization: Bearer <token>"
```

**Claude Desktop, Cursor and other clients with HTTP support**: *Copy JSON config* in the settings gives

```json
{ "mcpServers": { "paper-manager": { "type": "http", "url": "http://127.0.0.1:27183/mcp" } } }
```

Clients that only start local programs (stdio) can use a bridge such as
`npx mcp-remote http://127.0.0.1:27183/mcp`.

## Tools

| Tool | What it does |
|---|---|
| `search_papers` | keyword or `semantic_query`; filter by status, tag, collection, `has_block` / `missing_block` (e.g. papers without a summary) |
| `get_paper` | properties and note of a paper |
| `get_paper_fulltext` | text of the paper's PDF |
| `get_block` / `set_block` | read or replace a `[!summary]` callout or a heading section |
| `list_tags`, `list_collections`, `list_statuses` | what exists in the library |
| `update_paper` | status, rating, tags, any property |
| `write_paper_content` | write the note body |
| `import_papers` | import papers by link, id or title |

## Example prompts

- "Which papers in Reading List have no summary yet? Summarize the first three from their full text and
  write the summaries."
- "Suggest consistent tags for my RAG papers, reusing existing tags, and apply them."
- "Import these papers and put them in the collection Explainable RAG: …"
