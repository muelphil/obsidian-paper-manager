# Lookup services and API keys

Imports and *Find PDF & complete metadata* look papers up in free scholarly services. They all work
**without an API key**. Keys are optional and only raise your limits.

Settings → Import & BibTeX → **API keys for paper lookups (all optional)**:

| Key | What it helps with | Where to get it |
|---|---|---|
| **OpenAlex API key** | metadata by DOI, title search, open-access PDF links. Recommended: free, and without it lookups share an anonymous budget | [openalex.org](https://openalex.org) (free account) |
| **Semantic Scholar API key** | title search, open-access PDFs | [semanticscholar.org/product/api](https://www.semanticscholar.org/product/api) |
| **Crossref Metadata Plus token** | faster, more reliable Crossref lookups (paid service) | [crossref.org](https://www.crossref.org/services/metadata-retrieval/metadata-plus/) |

## Why keys can matter

Without keys, every user on your network (for example a whole university behind one IP address) shares each
service's anonymous budget, which can run out. A refused lookup then says which key would help.

## Speed

Lookups run in parallel and stop waiting for a service that does not answer, so one slow service does not
hold up an import.

## Which services are used when

See [Network use and privacy](../reference/privacy.md).
