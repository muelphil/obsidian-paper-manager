# PDFs

## Where PDFs are stored

Under **Settings → Import & BibTeX**, **Download PDFs** controls automatic downloads during import.
You can still attach PDFs manually when downloads are off.

Choose **PDF storage → Change…** to use one shared folder (the default) or store each PDF beside
its paper note. In the second mode, moving papers between collections with the plugin also moves
their PDFs. The paper's `pdf` property links to the file.

Review the move count before applying a change. The plugin moves existing PDFs linked through paper
properties and adds a numeric suffix if a filename is already taken. If multiple notes share a PDF
and their destinations differ, the file stays in place. Obsidian may prompt you to update other
links depending on your vault settings.

## Adding a PDF to a paper

- Choose **Attach PDF** in a paper note that has no available PDF,
- drop a PDF on the paper's row in the [paper table](paper-table.md),
- drop it into the open paper note,
- or use the drop field in step 4 of the [import](import.md), which matches many PDFs to
  their papers at once.

If a PDF is already linked, **Cancel** leaves it unchanged. **Replace link** makes the new PDF primary.
**Keep both** also saves the previous link in `additionalPDFs`. Both options leave the previous file
in the vault.

## Reading side by side

The PDF icon in the table, the note bar and the panels opens the PDF on the left and the note on the right.
Opening another paper's PDF reuses that layout.

## Citation popovers

Hover a citation in a PDF (for example "[12]") to see the bibliography entry, with **Import**, or **Open
note** when the paper is already in your vault. This needs PDFs with internal citation links, which most
LaTeX papers have (arXiv, ACL, NeurIPS, ACM). With the PDF++ plugin installed, the buttons are added to its
popover. Turn it off under Settings → PDF & MCP → *Citation popover*.

## Importing a selected reference

Select a reference anywhere (a PDF, a web page, a note) and run *Import paper from selected reference*.
