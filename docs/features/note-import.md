# Papers mentioned in a note

Turn any note that mentions papers, such as a deep-research report, meeting notes or a list of titles,
into links to paper notes.

Run the command *Import papers mentioned in this note and link them*, or right-click a note.

## How mentions are found

- **With a model** (see [AI models](../configuration/ai-models.md)): the model reads the note in parts and
  returns every mention with title, first author, year, venue and whether it can be found online. Long
  notes are split; how many parts run at once is set next to the model.
- **Without a model**: links, identifiers, quoted titles and `Author et al. (year)` labels.

## Your library first

Each mention is first looked up in your vault: by identifier, title similarity (including aliases), first
author and year, and short names such as `RAGLens:`. Ambiguous cases are decided by the model when one is
set. Only the rest is searched online, several at a time. Mentions with only author and year are never
searched online.

## Import and link

The [import dialog](import.md) opens at the check step with the new papers selected. After the import,
every mention becomes a link such as `**[[note|Wallat et al. (2025)]]**`. How links are placed in
checklists follows the [checklist settings](checklists.md).

The Check step shows the source line and proposed link for each matching phrase. Repeated mentions
can link to the same paper. Existing links, properties and code examples stay untouched. Other mentions
on the same line are still checked. If the note changes during the import, run the command again
to review the updated positions.
