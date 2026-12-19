# BibTeX and export

## Citation keys

Keys follow a pattern (Settings → Import & BibTeX → *Citekey pattern*, default `{auth}{year}` → `friel2024`).
For duplicates, `a`, `b`, … are appended. A key you set yourself in a note's `citekey` property is kept.
After inserting a Pandoc citation, choose **Pin citekey** in the notification to save the generated
key to the paper. This keeps it stable across moves and new imports. If two notes have the same
custom key, give each a distinct key before exporting their references.

## BibTeX entries

There is no hidden BibTeX database. Each entry is built when needed: from the paper's `bibtex` property if
it has one (for example written by your import template), otherwise from title, authors, year, venue and
identifiers.

- **Copy BibTeX**: row menu, selection bar (`⋯`), note bar, command.
- **`.bib` files**: the command *Write a BibTeX file for each collection* writes
  `<collection>/<collection>.bib` (for example `Reading List/Reading List.bib`). With *Keep a BibTeX file
  per collection* on, these files stay up to date. Obsidian hides `.bib` files in the file explorer unless
  *Files and links → Detect all file extensions* is on.

Generated files carry a warning on the first line. Keep that line intact for synchronization.
If the usual filename already belongs to you, the plugin tries `<collection>.paper-manager.bib`
in the same folder. It stops if both names are occupied by unmarked files. When the last paper
moves out of a collection, the next sync clears the entries in its generated bibliography.

## References

**Copy references** (selection bar, row menu, note bar) copies formatted references for the selected
papers.

## Export with templates

Select papers → **Export…** (selection bar `⋯`, row menu, note bar, or the *Papers in this note* panel).

- Built-in templates: summaries for sharing, reading list, references, BibTeX, table.
- Your own templates: Settings → Notes, links & export → *Export templates*, written in
  [Liquid](https://liquidjs.com/tutorials/intro-to-liquid.html).
- Edit the result in the dialog, copy it, or save it as a note.

Variables per paper are listed under [Templates](../configuration/templates.md#export-templates).
