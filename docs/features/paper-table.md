# Paper table

![The paper table with collections, ratings, statuses and tags](/screenshots/table.png)

The paper table is a layout for [Obsidian Bases](https://help.obsidian.md/bases). It shows the papers of a
base as a table built for reading lists.

## Set it up

1. Create a base (right-click a folder → **New base**) or open an existing one.
2. In the view menu, set the layout to **Papers**.
3. Pick the columns with the **Properties** menu of Bases; group with **Group**, filter with **Filter**.

## Columns

- **Selection checkbox**, for bulk actions.
- **Title** with the year. Hover for a preview, click to open (Settings → General → *Open papers*: current
  tab, new tab or split).
- **PDF**: opens the PDF and the note side by side. Rows without a PDF accept a dropped PDF file.
- Every property you chose, with special rendering:
  - **status** → colored pill: click for the next status, right-click for all statuses,
  - **rating** → stars,
  - **tags** → pills: click to filter by the tag (underscores show as spaces),
  - **dates** → in the format from Settings → General → *Date format in the paper table*.
- **`⋯` menu** with all actions for the paper.

Click a column header to sort (ascending → descending → off); drag a column border to resize. Sorting
always uses the real value, also for dates. Avoid formula columns such as `dateImported.format(…)` for
sorting, since they sort as text.

## Bar above the table

- **Search**: keyword search over title, authors and tags. With an embedding model, the icon in the search
  box switches to [semantic search](semantic-search.md) (type a description, press Enter).
- **+ Import**: opens the [import dialog](import.md).
- **Status** filter and **saved views** (an *Inbox* view and your own; Settings → Table & collections →
  *Saved views*).
- Click anywhere on an active tag or status above the table to remove that filter. **Clear all**
  removes all filters and keeps the current sort order.
- **Collections**: one button per collection; drop papers on them to move them. See [Collections](collections.md).

## Selecting papers

Selection works like a file manager: click a row to select it, Ctrl/Cmd-click to add, Shift-click for a
range. Group headers have their own checkbox. The header checkbox selects all visible papers; with papers
selected, it clears the selection. Clicking empty space below the rows also clears it.

Bulk actions and dragging a selection apply only to visible selected papers. The footer shows how
many selected papers the filters exclude. Choose **Keep visible only** to drop the hidden selection.

While visible papers are selected, the header becomes an action bar.

- **Status**, **Move**, **Copy references**, **Summarize**,
- the number selected (and how many filters hide),
- **`⋯`** at the far right: Copy BibTeX, Export…, Find PDF & complete metadata, open with institutional
  access, suggest tags, fill a property, set a property, and more.

The labels hide when the table is narrow; tooltips name every button.

## Adding a PDF later

Drop a PDF file on a paper's row, from your computer or from Obsidian's file explorer. The plugin stores it under the note's name in the [configured location](pdfs.md#where-pdfs-are-stored) and links it in the `pdf` property.
