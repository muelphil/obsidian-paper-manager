# Templates

Templates use [Liquid](https://liquidjs.com/tutorials/intro-to-liquid.html): `{{ variable }}` inserts a
value, `{% if … %}` and `{% for … %}` add logic, filters such as `| json` format values. Empty values count
as false, so `{% if doi %}` skips papers without a DOI.

## Note template

Settings → Import & BibTeX → **Note template**: a note in your vault used for new paper notes. Empty = the
built-in template:

```liquid
---
title: {{ title | json }}
authors:
{%- for a in authors %}
  - "[[{{ a }}]]"
{%- endfor %}
date: {{ date }}
{%- if arxivId != "" %}
arxivId: {{ arxivId }}
{%- endif %}
{%- if doi != "" %}
doi: {{ doi }}
{%- endif %}
url: {{ url }}
pdf: {{ pdfLink | json }}
venue: {{ venue | json }}
abstract: {{ abstract | json }}
dateImported: {{ dateImported }}
provider: {{ provider }}
aliases:
  - {{ alias | json }}
status: {{ status | json }}
rating: 0
tags:
  - {{ paperTag }}
---
```

Variables:

| Variable | Content |
|---|---|
| `title`, `authors` (list), `date`, `year`, `venue`, `abstract` | paper metadata |
| `doi`, `arxivId`, `id` (arXiv id or DOI), `url` | identifiers and landing page |
| `pdfLink` | link to the stored PDF, empty without one |
| `alias` | `Author et al. (year)` |
| `citekey`, `bibtex` | citation key and BibTeX entry |
| `dateImported` | time of the import |
| `status` | the first status of your list |
| `paperTag` | the paper tag |
| `provider` | the source the metadata came from |

## File name

Settings → Import & BibTeX → **File name**: Liquid pattern for new notes and their PDFs, default
`{{ title }}`. Characters not allowed in file names are removed.

## Export templates

Settings → Notes, links & export → **Export templates**. Variables per paper:

`title`, `authors`, `authorsText`, `year`, `shortcut`, `reference`, `bibtex`, `citekey`, `url`, `link`,
`path`, `status`, `rating`, `tags`, `collection`, `abstract`, `summary`, `body`, and `fm.<property>` for any
frontmatter property.

## Summarizer instructions

Settings → AI models → *Instructions*. The note's frontmatter and `%% comments %%` are not sent;
`{{pdf_markdown}}` marks where the paper text goes (without it, the text is sent after the instructions).
See [AI features](../features/ai.md#summaries).
