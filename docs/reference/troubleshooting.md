# Troubleshooting

## A note does not show up as a paper

- It needs the paper tag (Settings → General → *Paper tag*) in its `tags` property.
- It must not be in an *ignored folder* (Settings → Table & collections).
- Check the property mapping (Settings → General → *Properties*) if the title or authors are missing.

## The paper table is empty or missing

- The core plugin **Bases** must be enabled.
- Set the base view's layout to **Papers**.
- The base's own filters may hide papers; check Bases' **Filter** menu.

## The sidebar panels are gone

A closed panel is not added back automatically. Use its ribbon icon, the command *Open the … panel*, or
Settings → Table & collections → *Add the panels to the sidebars*.

## Plugins missing on a phone

If you sync the vault with a third-party tool, check that the hidden `.obsidian` folder is synced; some sync
apps skip folders that start with a dot.

## A lookup was refused or is slow

Public services limit anonymous requests, shared by everyone on your network. Add the free OpenAlex key, see
[Lookup services](../configuration/lookup-services.md).

## No PDF after the import

The publisher does not allow automatic downloads. Use step 4 of the [import](../features/import.md): open
the pages (through [institutional access](../configuration/institutional-access.md) if you have it),
download the PDFs and drop them in. Or use the arXiv preprint.

## AI buttons are dimmed

No model is set up. Click the button, then *Open AI model settings*. See [AI models](../configuration/ai-models.md).

## The model does not answer or errors

Use the **test** button next to the model: it shows the exact error. For rate-limit or server errors, lower
**at once** next to the model. Copy the log from the progress dialog to see what was sent and returned.

## Notes starting with a byte order mark

Some editors and importers start files with an invisible byte order mark. Obsidian then fails to update
their frontmatter correctly. The plugin removes the mark before it changes a note's properties.

## Reporting a bug

Open an issue on [GitHub](https://github.com/muelphil/obsidian-paper-manager/issues) with the steps to
reproduce it and, for AI or import problems, the copied log.
