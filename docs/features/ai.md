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
  append or replace. If you close the dialog, click **Review pending summaries** in the status bar
  to resume. Drafts are held in memory until you review them or the plugin reloads.
- **Built-in instructions** start with a short summary callout highlighting the question and main
  finding. The note includes bibliographic information, key concepts where useful, a step-by-step
  methodology, findings and contributions, and limitations. A **Research Opportunities** section
  appears only when the evidence suggests a specific follow-up study.
- **Your own instructions**: Settings → AI models → *Instructions* → *Create prompt note* makes an editable
  copy of the built-in text, or point *Or use an existing note* to any note. Its frontmatter is ignored;
  `{{pdf_markdown}}` marks where the paper text goes.
- **After summarizing**, the paper can get a status (*Status after summarizing*).
- Several papers are summarized at once (the *at once* setting of the summarizer model).
  Papers you summarize while others are still running join the same queue.

## Add a section

Open a paper note and choose **⋯ → Add a section (LLM)** or run **Add a section to the current
paper note (LLM)**. This works even if the note has no headings.

1. Keep **Example** for a worked example from the paper or enter your own heading. The plugin
   adds the Markdown `##` prefix.
2. Choose the end of the note or a level 2 section to insert after. Any subsections stay together.
3. Edit the instruction and choose **Generate**. For example, ask the model to trace one example
   from the input through each step to the reported result.
4. Review the draft against the paper. **Edit instruction**, **Try again** and **Discard** leave the
   note unchanged. Choose **Add section** to insert the draft. If the note changes during the review,
   check the insertion point and generate again.

Both section tools use the model for other tasks, the note context and text from the linked PDF
when available. Without a PDF, only the note and its metadata are available to the model.

## Rewrite a section

Use **Rewrite a section (LLM)** to ask for a new draft of one part of a paper note. For example,
you could turn a long Methods section into a checklist while keeping the rest of the note as it is.

1. Open a paper note and choose **⋯ → Rewrite a section (LLM)** on the action bar. You can also run
   **Rewrite a section of the current paper note (LLM)** from the command palette.
2. Pick a Markdown heading. The selection includes the heading and everything up to the next heading
   at the same or a higher level. For example, `## Methods` includes `### Participants` and stops
   before `## Results`. If the note has no headings, add one first.
3. Edit the instruction and choose **Generate**. Try “List the steps in order, keep the sample sizes
   and flag any missing details.”
4. Review the rendered draft. **Try again** generates another version with the same instruction.
   **Discard** leaves the note alone. Only **Replace section** writes the draft into the note,
   including the heading and any subsections. The PDF and note properties stay unchanged.
   If you edit the note during review, the plugin blocks replacement and keeps the draft visible.
   Reopen the command to generate from the latest text.

**What the model sees** depends on the available material. The [model for other tasks](../configuration/ai-models.md)
receives your instruction, the selected section, the title, authors, year, abstract, the first 6,000
characters of the note body and text extracted from the linked PDF up to the configured limit.
You can use this without a PDF. Check the draft against the paper before accepting it.

## Other tasks

- **Suggest tags**: proposes tags, preferring tags you already use; you pick which to add.
- **Fill a property (LLM)**: fills one property for many papers, for example `datasets`, to compare them in
  the table.
- **Find papers in a note**: see [Papers mentioned in a note](note-import.md).

Without a model, **Set a property…** writes the same value into all selected papers (for example
`recommendedBy` → a name). The dialog previews replacements. List properties keep existing values.
Leaving the value blank disables **Set**. To delete a scalar property, choose **Remove property**.

## Progress and logs

Batch jobs open a progress dialog with one row per paper or step and live progress while the model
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
