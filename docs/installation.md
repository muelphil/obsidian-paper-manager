# Installation

Paper Manager++ works on desktop (Windows, macOS, Linux) and mobile (iOS, Android). It needs Obsidian
1.11.4 or newer, with the core plugin **Bases** enabled for the paper table.

## From Obsidian's Community plugins

1. Open **Settings → Community plugins**. If asked, turn off Restricted mode.
2. Click **Browse** and search for **Paper Manager++**.
3. Click **Install**, then **Enable**.

Updates appear under **Settings → Community plugins → Check for updates**.

## Manual installation

Use this for a version that is not in the directory yet, or to test a release.

1. Download `main.js`, `manifest.json` and `styles.css` from the
   [latest release](https://github.com/muelphil/obsidian-paper-manager/releases/latest).
2. In your vault, create the folder `.obsidian/plugins/paper-manager-plus/`. The `.obsidian` folder is
   hidden on most systems; show hidden files to see it.
3. Copy the three files into that folder.
4. Restart Obsidian (or reload it), then enable **Paper Manager++** under **Settings → Community plugins**.

## On a phone or tablet

Install it from Community plugins on the device, or sync a vault that already has the plugin. When you sync
the vault with a third-party tool (Google Drive, Syncthing, …), make sure the hidden `.obsidian` folder is
synced too; some sync apps skip folders that start with a dot.

Not available on mobile: the [MCP server](features/mcp.md) (it needs a desktop app) and streaming of model
answers (summaries appear when they are complete).

## Next step

[Getting started](getting-started.md)
