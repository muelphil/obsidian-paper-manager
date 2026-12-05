# Institutional access

Many publishers give PDFs only to subscribing institutions. If your university or company library has a
proxy (EZproxy, OpenAthens, …), the plugin can open paper pages through it, so your institution's licences
apply. You sign in with your library as usual.

## Set it up

Settings → Import & BibTeX → **Institutional access proxy**. Accepted values:

| Form | Example | Result |
|---|---|---|
| EZproxy host | `kb-ku.idm.oclc.org` | `https://kb-ku.idm.oclc.org/login?url=<page>` |
| Prefix | `https://proxy.example.edu/login?url=` | prefix + page |
| Pattern with `{url}` | `https://go.openathens.net/redirector/example.edu?url={url}` | `{url}` replaced by the page |

Your library's website usually documents its proxy address, often as a "bookmarklet" or "off-campus access"
link.

## Where it is used

- **Open with institutional access** in the paper menu (row menu, selection bar `⋯`, note bar `⋯`).
- **Open N via institutional access** in [step 4 of the import](../features/import.md).

Download the PDFs in the browser and drop them into the import dialog, the paper's row or the paper note.

Without a proxy, these entries are hidden and the import dialog shows where to set one up. The proxy is
only contacted when you click one of these entries.
