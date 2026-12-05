/** The custom summarizer prompt as a vault note: create it from the built-in text, follow renames. */
import { Notice, TFile, normalizePath } from "obsidian";
import type PaperManagerPlugin from "../../main";
import { DEFAULT_INSTRUCTIONS } from "./prompt";

export const PROMPT_FILE_NAME = "Paper summarizer prompt.md";

const EXPLANATION = `%%
Paper Manager++ summarizer prompt. Edit the instructions below freely; this note can be renamed or moved, the plugin follows it.
- The whole note (without frontmatter and without these %% comments %%) is sent to the model as instructions.
- Title, authors, year, URL and the PDF text are sent after the instructions.
- To place the PDF text yourself, write {{pdf_markdown}} where it should go; then everything is sent as one message.
- To go back to the built-in prompt, clear the file in Settings → Paper Manager++ → AI models → Summarizer.
%%

`;

export function promptFileContent(): string {
	return EXPLANATION + DEFAULT_INSTRUCTIONS + "\n";
}

/** Creates the prompt note (next to nothing else: vault root, unique name), selects it and opens it. */
export async function createPromptFile(plugin: PaperManagerPlugin): Promise<TFile> {
	const { vault } = plugin.app;
	let path = normalizePath(PROMPT_FILE_NAME);
	for (let i = 2; vault.getAbstractFileByPath(path); i++) path = normalizePath(PROMPT_FILE_NAME.replace(".md", ` ${i}.md`));
	const file = await vault.create(path, promptFileContent());
	plugin.settings.summarizer.promptPath = file.path;
	await plugin.saveSettings();
	await plugin.app.workspace.getLeaf("tab").openFile(file);
	new Notice(`Created "${file.path}". Edit it, and move or rename it as you like.`);
	return file;
}

/** Keeps the setting pointing at the prompt note when it is renamed or moved. */
export function registerPromptFileTracking(plugin: PaperManagerPlugin): void {
	plugin.registerEvent(
		plugin.app.vault.on("rename", async (file, oldPath) => {
			if (file instanceof TFile && plugin.settings.summarizer.promptPath === oldPath) {
				plugin.settings.summarizer.promptPath = file.path;
				await plugin.saveSettings();
			}
		}),
	);
}
