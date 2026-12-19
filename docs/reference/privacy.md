# Network use and privacy

- The plugin contacts online services **only when you use a feature that needs them** (import, find PDF,
  summarize, …). Nothing is requested when Obsidian starts or in the background. The one exception is
  opt-in: *Keep the index up to date* for [semantic search](../features/semantic-search.md), off by default.
- No telemetry, no account, no ads.
- The plugin reads and writes only files inside your vault.

## Vault and clipboard access

The plugin lists vault files to find paper notes, collections and Bases, match citations, and keep
links and reading checklists in sync. The **Ignored folders** setting excludes papers from the
library. It does not prevent Obsidian from returning those paths or hide other notes that link to papers.

Copy actions write to the system clipboard. These include copying references, exports, summaries,
note links, job logs and MCP setup instructions. The plugin does not read your clipboard.

## Paper metadata and PDFs

Used by [import](../features/import.md), *Find PDF & complete metadata*, citation popovers in PDFs and
[papers mentioned in a note](../features/note-import.md). These free public APIs are queried **without an
API key** when none is set ([optional keys](../configuration/lookup-services.md)). The paper's DOI, id,
title or reference text is sent to look it up.

| Service | Used for | Key |
|---|---|---|
| Crossref (`api.crossref.org`) | metadata by DOI, matching free-text references | none needed; Metadata Plus token optional |
| OpenAlex (`api.openalex.org`) | metadata by DOI, title search, open-access PDF links | optional (free, recommended) |
| Semantic Scholar (`api.semanticscholar.org`) | title search, open-access PDF links | optional |
| DBLP (`dblp.org`) | title search (computer science) | none |
| arXiv (`export.arxiv.org`, `arxiv.org`) | arXiv metadata and PDFs; arXiv HTML text for summaries | none |
| doi.org and publisher pages | landing pages and PDFs of the papers you import | none |

**Only when you import a link from that site**: ACL Anthology, OpenReview, PMLR, NeurIPS proceedings, CVF
Open Access, bioRxiv / medRxiv, Europe PMC, HAL, SSRN, Zenodo, and any other web page you paste (its page
metadata is read).

## Only when you configure them

- **LLM endpoints** ([AI models](../configuration/ai-models.md)): your own endpoints, for summaries, tags,
  properties, adding and rewriting sections, finding papers in notes, semantic search and reranking. The paper or note text a
  task needs is sent to the endpoint you chose. Keys are kept in Obsidian's secret storage.
- **Institutional access proxy** ([Institutional access](../configuration/institutional-access.md)): only
  when you click *Open with institutional access*; pages open through your library's proxy, where you sign
  in yourself.
- **MCP server** ([MCP](../features/mcp.md), off by default): a local server on `127.0.0.1` for AI
  assistants on your computer. It does not accept connections from other machines.
