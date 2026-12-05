# AI features

AI features are optional. The plugin ships with **no model and no endpoint**: you add your own
([AI models](../configuration/ai-models.md)), and requests go only there. Without a model, AI buttons and
menu entries are dimmed; clicking one explains what is missing and opens the AI model settings.

## Summaries

**Summarize** (note bar, selection bar, row menu, command) writes a structured summary into the paper note.

- **Source text**: the paper's arXiv HTML version when it has one (cleaner than PDF text), otherwise the
  linked PDF. When the preprint is more than six months older than the published paper, the vault PDF is
  used instead, with a warning. A summary is never written from the abstract alone: without full text it
  stops with an error.
- **Empty notes** get the summary directly. **Notes with content** get a review dialog: discard, copy,
  append or replace.
- **Built-in instructions** produce a summary callout, bibliographic information, key concepts,
  methodology, findings and contributions, and limitations.
- **Your own instructions**: Settings → AI models → *Instructions* → *Create prompt note* makes an editable
  copy of the built-in text, or point *Or use an existing note* to any note. Its frontmatter is ignored;
  `{{pdf_markdown}}` marks where the paper text goes.
- **After summarizing**, the paper can get a status (*Status after summarizing*).
- Several papers are summarized at once (the *at once* setting of the summarizer model).

## Other tasks

- **Suggest tags**: proposes tags, preferring tags you already use; you pick which to add.
- **Fill a property (LLM)**: fills one property for many papers, for example `datasets`, to compare them in
  the table.
- **Rewrite a section**: rewrites a section of the note, with a review before anything changes.
- **Find papers in a note**: see [Papers mentioned in a note](note-import.md).

Without a model, **Set a property…** writes the same value into all selected papers (for example
`recommendedBy` → a name; list properties get the value added).

## Progress and logs

Every AI action opens a progress dialog with one row per paper or step and live progress while the model
answers (reasoning and answer as they stream in, on desktop). Only the list scrolls; the summary and buttons
stay visible.

- **Copy log** copies what was sent, which reasoning setting the server accepted, timings, retries and
  errors.
- **Run in background** keeps the job in the status bar.
- Quick tasks that get no response are cancelled after 20 seconds and retried.

## Related

- [AI models](../configuration/ai-models.md): endpoints, reasoning effort, requests at once, model test
- [Semantic search](semantic-search.md)
- [MCP server](mcp.md): let an assistant such as Claude do these tasks
