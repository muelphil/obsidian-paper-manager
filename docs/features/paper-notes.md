# Paper notes

![A paper note with its header, action bar and summary](/screenshots/note.png)

## Paper header

Under the note title, a header shows the authors; venue, year, PDF and web link; and the tags. Click a tag
to open the paper table filtered by it.

- Turn it on or off: Settings → General → *Show paper metadata under the title* (needs Obsidian's
  "Show inline title").
- With *Collapse properties of paper notes*, the properties block starts collapsed, so the note reads like
  a paper.
- *Keep the leading callout rendered*: when a note starts with a summary callout, Obsidian would show it as
  raw text because the cursor starts on the first line. With this on, the cursor is placed below it.

## Action bar

Below the properties (Settings → General → *Show the action bar in paper notes*):

- **Status** pill and **rating** stars,
- **PDF**: opens the PDF and the note side by side. Opening the PDF of another paper reuses an existing
  "PDF left, note right" layout,
- **Reference**: copies the scientific reference,
- **BibTeX**: copies the BibTeX entry,
- **Move**: moves the paper to another collection,
- **Summarize**: writes a summary with your model (see [AI features](ai.md)),
- **`⋯`** opens more actions, including export, tag suggestions, [Add a section](ai.md#add-a-section)
  and [Rewrite a section](ai.md#rewrite-a-section).

**Find PDF & complete metadata** appears when the paper lacks a linked PDF, year, abstract or source
(URL or identifier). **Open with institutional access** appears for a missing PDF when a
[library proxy](../configuration/institutional-access.md) and a publisher link are available.

## Adding a PDF

Drop a PDF into an open paper note to store it in the [configured location](pdfs.md#where-pdfs-are-stored) and link it in the `pdf` property.

## Deleting a paper

Right-click a paper note → **Delete paper (note and PDF)**, or the command *Delete the current paper*. A
dialog lists what is deleted: the note and its PDF (the PDF is kept if another note links to it), and how
many notes link to the paper. Those links become plain text with their display text. Files go to the trash
as set in Obsidian (Files and links → Deleted files).
