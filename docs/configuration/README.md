# Settings overview

**Settings → Paper Manager++** has six tabs.

| Tab | Main settings |
|---|---|
| **General** | Paper tag, how papers open, hidden tags, tag colors, date format, action bar, paper header, collapsed properties, property mapping |
| **Table & collections** | Paper subfolders, ignored folders, sidebar panels, statuses, saved views |
| **Import & BibTeX** | Folder for new notes, PDF storage and downloads, [institutional access](institutional-access.md), [note template](templates.md), file name, [API keys for lookups](lookup-services.md), citekey pattern, BibTeX files per collection |
| **AI models** | [LLM endpoints, models, reasoning, requests at once](ai-models.md), summarizer instructions, [semantic search](../features/semantic-search.md) |
| **Notes, links & export** | [Checklists](../features/checklists.md), [paper search and citation triggers](../features/links-and-citations.md), [export templates](templates.md#export-templates) |
| **PDF & MCP** | [Citation popover](../features/pdfs.md), [MCP server](../features/mcp.md) |

## Property mapping

Settings → General → *Properties*: for each field (title, authors, date, PDF, status, rating, tags, …), the
frontmatter property names to read. Several names can be given, separated by commas; the first one present
in a note is used. Title falls back to the file name.

## Statuses

Settings → Table & collections → *Statuses*: name, color, checkbox character and icon of each status. The
order is the click order of status pills. The first status is given to newly imported papers.

## Saved views

Settings → Table & collections → *Saved views*: named combinations of filters (status, tags, collection,
search) shown as buttons above the table. *Inbox* is built in.
