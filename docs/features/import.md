# Importing papers

![The import dialog, checking three papers](/screenshots/import.png)

Click **+ Import** above the paper table, or run the command *Import papers*. The dialog has four steps.

## 1. Input

Paste text and choose what it contains:

- **Links and identifiers**: URLs, DOIs, arXiv ids, PubMed ids, … (see [supported sources](#supported-sources)),
- **Titles**, one per line,
- **Reference-list entries**, e.g. a bibliography copied from a paper,
- **BibTeX**, pasted or loaded from a `.bib` file.

Choose a collection using the same controls as the paper table. Up to five collections appear as
buttons. With more, use the dropdown. **+** adds a collection. New papers follow the collection's
[paper subfolder setting](collections.md#paper-subfolders).

Set automatic downloads and [PDF storage](pdfs.md#where-pdfs-are-stored) under **Settings → Import & BibTeX**.

## 2. Check

Review the matches before importing.

- New papers start selected. Review uncertain matches before selecting them.
- **Select all** includes new and uncertain matches and existing papers missing a PDF. Failed lookups
  and papers that already have a PDF have disabled checkboxes.
- If you select only existing papers with missing PDFs, **Add missing PDFs** goes directly to step 4.
  Importing mentions from a note also links existing papers, independently of the PDF selection.
- The chevron at the end of a row shows the paper's abstract below it; **Show all abstracts** opens them all.

## 3. Import

The import runs in the background; its progress is in the status bar (click it to open the dialog again).
When it is done:

- **Copy note links** copies a list with each input and a link to its note,
- a single imported paper is opened,
- if papers have no PDF, **Add N missing PDFs** leads to step 4.

New notes are named after the paper's title and created from your [note template](../configuration/templates.md).

## 4. PDFs (optional)

This step appears only for selected papers that still need PDFs. Automatic downloads can fail if a
publisher requires a login or has no open copy. Use **Open paper** to visit the source, then drop
the file on the row or click to choose a file.

- **Drop field**: drop any number of downloaded PDFs, as often as you like. Each file is matched to its paper
  by DOI, by the title on its first page or by its file name. Files that match nothing can be assigned by
  hand. Replacing an existing PDF shows a warning.
- **Open N in browser**: opens each paper's page, so you can download the PDFs and drop them in.
- **Open N via institutional access**: the same through your library's proxy (see
  [Institutional access](../configuration/institutional-access.md)).
- **Use N arXiv preprints**: downloads the free arXiv version for papers that have one; the note gets
  `pdfSource: arXiv <id>`. Also available per row.

You can skip this step and add PDFs later by dropping them on the paper's row in the table or into the
paper note.

## Published PDF first

For a published paper, the PDF of the published version is used. Its arXiv preprint is never used
automatically (its id is still stored, e.g. for the summarizer).

## Supported sources

| Source | Recognized | PDF downloaded automatically |
|---|---|---|
| arXiv | links, ids, alphaXiv, Hugging Face papers | yes |
| ACL Anthology, OpenReview | links | yes |
| bioRxiv / medRxiv | links, `10.1101/…` DOIs | yes |
| PubMed / PMC / Europe PMC | links, `PMID: …`, `PMC…` ids; title search | when open access |
| PMLR, NeurIPS, CVF Open Access | proceedings pages and PDF links | yes |
| DBLP | `dblp.org/rec/…` links; title search | via arXiv or an open-access copy |
| HAL | `hal.science` links | when deposited |
| Zenodo | records, `10.5281/zenodo.…` DOIs | yes |
| SSRN | abstract links, `10.2139/ssrn.…` DOIs | no (browser only) |
| Any DOI | `doi.org` links, DOIs inside publisher links (ACM, Springer, Wiley, …) | open-access copy if OpenAlex knows one |
| Publisher pages | IEEE, ScienceDirect, Nature, Science, PLOS, MDPI, Frontiers, ResearchGate, … | open publishers only |

Titles are searched in OpenAlex, arXiv, DBLP, Europe PMC and Semantic Scholar. Which services are contacted
and why: [Network use and privacy](../reference/privacy.md).

## Completing existing papers

**Find PDF & complete metadata** (row menu, note menu or command) looks a paper up again and fills missing
properties and the PDF.

## Related

- [Papers mentioned in a note](note-import.md)
- [Citation popovers in PDFs](pdfs.md)
- [API keys for lookups](../configuration/lookup-services.md)
