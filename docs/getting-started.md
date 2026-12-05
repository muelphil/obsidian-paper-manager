# Getting started

## 1. Check how papers are recognized

**Settings → Paper Manager++ → General**

- **Paper tag**: notes with this tag are papers (default `paper`).
- **Properties**: which frontmatter properties hold title, authors, date, PDF, status, rating and so on.
  Several names can be given, separated by commas; the first one found in a note is used. If your notes
  already use other names (e.g. `year` instead of `date`), enter them here.

## 2. Define your reading statuses

**Settings → Table & collections → Statuses**

Each status has a name, a color and a checkbox character, e.g. *pending* `[ ]`, *summarized* `[/]`,
*done* `[x]`. Clicking a status pill moves a paper to the next status in this order. The checkbox
characters connect statuses to [reading checklists](features/checklists.md).

## 3. Create the paper table

1. Create a base: right-click a folder → **New base**.
2. In the base's view menu, set the layout to **Papers**.
3. Choose the columns with Bases' **Properties** menu.

See [Paper table](features/paper-table.md).

## 4. Import your first papers

Click **+ Import** above the table (or run the command *Import papers*), paste a few links, DOIs or titles,
and follow the four steps. See [Importing papers](features/import.md).

## 5. Optional

- **Sidebar panels** appear automatically: *Paper collections* on the left, *Papers in this note* on the
  right. See [Sidebar panels](features/sidebar-panels.md).
- **AI features**: add a model endpoint under **Settings → AI models**. See [AI models](configuration/ai-models.md).
- **API keys** for paper lookups (free, recommended for heavy use): see [Lookup services](configuration/lookup-services.md).
- **Institutional access** for paywalled PDFs: see [Institutional access](configuration/institutional-access.md).
- **Ignored folders**: if notes outside your library carry the paper tag (e.g. clipped posts), add their
  folders under **Table & collections → Ignored folders**.
