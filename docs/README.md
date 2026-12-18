# Paper Manager++

Use **Search the docs** in the sidebar or press **Ctrl+K** (**Cmd+K** on Mac). Search for a command
such as [Rewrite a section](features/ai.md#rewrite-a-section) and press **Enter** to open the first result.

**Organize, import and summarize scientific papers in Obsidian.**

Paper Manager++ turns your vault into a research library. Each paper is a regular Markdown note with
properties (title, authors, year, PDF, status, rating, tags, …). The plugin adds what a reference manager
gives you, without leaving Obsidian and without a hidden database:

- a **paper table** for Obsidian Bases, with sorting, filters, statuses, ratings and bulk actions,
- **collections** (folders of papers) with drag and drop,
- **import** from links, DOIs, arXiv ids, titles, reference lists and BibTeX, including PDFs,
- **import papers mentioned in a note**, e.g. a deep-research report, and link them,
- **reading checklists** whose checkboxes follow each paper's status,
- **BibTeX**, citation keys and **export** with templates,
- optional **AI features** with your own model: summaries, tags, properties, semantic search,
- an **MCP server**, so AI assistants such as Claude can search and edit your library.

## Who it is for

Researchers and students who read many papers and keep notes about them in Obsidian: literature reviews,
reading lists, thesis research, keeping up with a field. Because papers are plain notes, everything stays
yours: you can link them, search them, sync them and use them with other plugins.

## How it works

A **paper** is any note with the tag `paper` (configurable). Its properties are read through a mapping you
can adjust, so existing paper notes work as they are. The plugin never stores papers anywhere else: the
table, the panels, BibTeX and export are all built from your notes.

## Where to start

1. [Install the plugin](installation.md).
2. [Set it up in five minutes](getting-started.md).
3. Browse the [features](features/README.md).

AI features are optional and need an endpoint you configure yourself; see [AI models](configuration/ai-models.md).
The plugin only goes online when you use a feature that needs it; see [Network use and privacy](reference/privacy.md).

## License

[MIT](https://github.com/muelphil/obsidian-paper-manager/blob/main/LICENSE) © Philip Müller
