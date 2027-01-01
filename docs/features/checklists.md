# Reading checklists

![A reading list whose checkboxes show the status of each paper](/screenshots/checklist.png)

Tasks that link to a paper are tied to its status, so a reading list such as

```markdown
- [ ] [[Attention Is All You Need|Vaswani et al. (2017)]]
- [/] [[RAGBench|Friel et al. (2024)]]
- [x] [[DecodingTrust|Wang et al. (2023)]]
```

always shows where each paper stands. Markdown links such as `[Paper](Paper.md)` also work.
Tasks in fenced code examples are ignored.

## Status characters

Each status has a checkbox character, set in the status table (Settings → Table & collections →
*Statuses*): for example pending `[ ]`, summarized `[/]`, done `[x]`, deferred `[>]`, irrelevant `[-]`.
Checkboxes show the status color and icon (*Status icons in checkboxes*).

## What stays in sync

- **Click a checkbox**: the paper gets the status of that character, and every other task linking to the
  paper, in this and other notes, gets the same checkbox (*Sync checkboxes across notes*).
- **Change the status** in the table, the note bar or through MCP: the checkboxes follow (*Status changes
  update checkboxes*).
- **Right-click a checkbox** (or the paper link) for a menu with all statuses; the cursor stays where it
  is (*Status menu on right-click*).
- **Several items at once**: select checklist lines and right-click inside the selection; the status is
  set for every selected paper task.
- Checked paper tasks are not struck through; other tasks keep Obsidian's style.

## Which tasks count

Settings → Notes, links & export → *Tasks tied to papers*:

- **Link at the start** (default): `- [ ] [[Paper]] …`,
- **Link anywhere** in the task,
- **Off**.
