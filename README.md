# Paper Manager++ for Obsidian

Organize, import and summarize scientific papers in Obsidian. Each paper is a regular note with
properties; the plugin adds a reference manager around them, without a hidden database.

**Documentation: [muelphil.github.io/obsidian-paper-manager](https://muelphil.github.io/obsidian-paper-manager/)**
(source in [`docs/`](docs/introduction.md))

## Features

- **Paper table** for Obsidian Bases: sorting, filters, statuses, ratings, tags, bulk actions
- **Collections**: folders of papers with drag and drop, and two **sidebar panels**
- **Import** from links, DOIs, arXiv ids, titles, reference lists and BibTeX, with PDFs; help for paywalled
  PDFs, including your library's proxy
- **Import papers mentioned in a note** (e.g. a deep-research report) and link them
- **Reading checklists** whose checkboxes follow each paper's status
- **Links and citations**: `@@` paper search, Pandoc citations
- **BibTeX**, citation keys and **export** with Liquid templates
- Optional **AI features** with your own model: summaries, tags, properties, semantic search
- **MCP server** so AI assistants can search and edit your library

The plugin works fully without an AI model; AI features stay dimmed until you configure one.

## Installation

- **Community plugins**: Settings → Community plugins → Browse → *Paper Manager++* → Install, Enable.
- **Manually**: copy `main.js`, `manifest.json` and `styles.css` from the
  [latest release](https://github.com/muelphil/obsidian-paper-manager/releases/latest) to
  `<vault>/.obsidian/plugins/paper-manager-plus/` and enable the plugin.

Then follow [Getting started](docs/getting-started.md).

## Network use

The plugin goes online only when you use a feature that needs it: paper lookups in public scholarly
services (Crossref, OpenAlex, Semantic Scholar, DBLP, arXiv, …), PDF downloads, and the AI endpoints you
configure yourself. Nothing runs in the background. No telemetry, no account.
Details: [Network use and privacy](docs/reference/privacy.md).

## Development

```bash
npm install
npm run dev     # build and watch
npm run build   # production build
npm run docs    # preview the documentation (run npm install in docs/ once)
npm run lint    # the checks of the Obsidian community review
npm run test:mcp  # MCP server test against a running Obsidian; with OPENAI_API_KEY and
                  # OPENAI_BASE_URL set, a model also answers through the tools
```

## License

[MIT](LICENSE) © Philip Müller
