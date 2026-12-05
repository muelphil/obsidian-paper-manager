# Importing papers

Click **+ Import** above the paper table, or run the command *Import papers*. The dialog has four steps.

## 1. Input

Paste text and choose what it contains:

- **Links and identifiers**: URLs, DOIs, arXiv ids, PubMed ids, … (see [supported sources](#supported-sources)),
- **Titles**, one per line,
- **Reference-list entries**, e.g. a bibliography copied from a paper,
- **BibTeX**, pasted or loaded from a `.bib` file.

Choose the collection for the new notes and whether to download PDFs.

## 2. Check

The lookup lists every input with its progress. Then you see what was found:

- **new**, **already in your vault**, **uncertain** (a possible match to confirm) or **not found**.
- Select the papers to import. The header checkbox selects all papers that can be imported.
- The chevron at the end of a row shows the paper's abstract below it; **Show all abstracts** opens them all.
- Papers already in your vault are shown checked and locked: they are not imported again.

## 3. Import

The import runs in the background; its progress is in the status bar (click it to open the dialog again).
When it is done:

- **Copy note links** copies a list with each input and a link to its note,
- a single imported paper is opened,
- if papers have no PDF, **Add N missing PDFs** leads to step 4.

New notes are named after the paper's title and created from your [note template](../configuration/templates.md).

## 4. PDFs (optional)

This step lists every paper of the import without a PDF, new ones and those already in your vault. Some
publishers only give PDFs to subscribing institutions or block automatic downloads; those papers show
*PDF gated*.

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
