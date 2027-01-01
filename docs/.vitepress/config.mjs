import { defineConfig } from "vitepress";

const REPO = "https://github.com/muelphil/obsidian-paper-manager";
const base = "/obsidian-paper-manager/";

const page = (text, link) => ({ text, link });

// The documentation used to have addresses such as #/features/ai?id=summaries.
const oldLinks = `if (location.hash.startsWith("#/")) {
    const [path, query] = location.hash.slice(2).split("?");
    const id = new URLSearchParams(query).get("id");
    location.replace("${base}" + path.replace(/(README)?(\\.md)?$/, "") + (id ? "#" + id : ""));
}`;

export default defineConfig({
    base,
    title: "Paper Manager++",
    description: "Import, organize and summarize scientific papers in Obsidian",
    lang: "en",
    head: [
        ["link", { rel: "icon", type: "image/svg+xml", href: `${base}icon.svg` }],
        ["script", {}, oldLinks],
    ],
    cleanUrls: true,
    themeConfig: {
        logo: "/logo.svg",
        nav: [
            { ...page("Documentation", "/getting-started"), activeMatch: "/(introduction|installation|getting-started|features|configuration)" },
            { ...page("Reference", "/reference/commands"), activeMatch: "/reference/" },
        ],
        sidebar: [
            {
                text: "Start",
                items: [
                    page("What is Paper Manager++?", "/introduction"),
                    page("Installation", "/installation"),
                    page("Getting started", "/getting-started"),
                    page("All features", "/features/"),
                ],
            },
            {
                text: "Organize",
                items: [
                    page("Paper table", "/features/paper-table"),
                    page("Collections", "/features/collections"),
                    page("Paper notes", "/features/paper-notes"),
                    page("Sidebar panels", "/features/sidebar-panels"),
                    page("Reading checklists", "/features/checklists"),
                ],
            },
            {
                text: "Import",
                items: [
                    page("Importing papers", "/features/import"),
                    page("Papers mentioned in a note", "/features/note-import"),
                    page("PDFs", "/features/pdfs"),
                ],
            },
            {
                text: "Write",
                items: [
                    page("Links and citations", "/features/links-and-citations"),
                    page("BibTeX and export", "/features/bibtex-and-export"),
                ],
            },
            {
                text: "AI",
                items: [
                    page("AI features", "/features/ai"),
                    page("Semantic search", "/features/semantic-search"),
                    page("MCP server", "/features/mcp"),
                ],
            },
            {
                text: "Configure",
                items: [
                    page("Settings overview", "/configuration/"),
                    page("AI models", "/configuration/ai-models"),
                    page("Lookup services and API keys", "/configuration/lookup-services"),
                    page("Institutional access", "/configuration/institutional-access"),
                    page("Templates", "/configuration/templates"),
                ],
            },
            {
                text: "Reference",
                items: [
                    page("Commands", "/reference/commands"),
                    page("Network use and privacy", "/reference/privacy"),
                    page("Troubleshooting", "/reference/troubleshooting"),
                ],
            },
        ],
        search: { provider: "local" },
        outline: [2, 3],
        socialLinks: [{ icon: "github", link: REPO }],
        editLink: { pattern: `${REPO}/edit/main/docs/:path`, text: "Edit this page" },
        footer: { message: "MIT licensed. © Philip Müller" },
    },
});
