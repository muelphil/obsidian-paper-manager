/** Prompt construction for paper summaries. The instructions can be replaced by a vault file. */
import type { Paper } from "../../core/paper";
import type { ChatMessage } from "../../core/llm";

/**
 * Shared default for summaries and new prompt notes. A custom vault note can
 * replace it and optionally place the source text with {{pdf_markdown}}.
 */
export const DEFAULT_INSTRUCTIONS = `# Role and goal

Write a structured literature note for Obsidian. Explain the paper to a colleague who has not read it. Make the note useful months later, when the details of the paper are unfamiliar. Assume no particular research agenda, project or technical background.

Explain what the authors investigated, what they did and why, what evidence they collected, what they found, what the work adds and where the evidence stops. Use the paper's actual method and results. Adapt the description to an experimental, theoretical, qualitative or review paper as appropriate.

# Evidence

Keep the authors' claims, the work they actually carried out, the results and your interpretation distinct. A claim in the abstract or conclusion alone is insufficient evidence. State which comparison or observation supports each important finding. Describe uncertainty, conflicting results and missing evidence explicitly. If the source is incomplete, qualify conclusions that depend on the missing part.

Use concrete verbs and factual language. Avoid promotional claims, unsupported assertions of novelty and vague descriptions of significance. Reserve statistical significance for results supported by the reported analysis. Never invent values, sources, examples, citations or URLs.

# Output structure

Use the following order. The numbered instructions below describe the note. Leave the numbers and the instructional headings out of the output.

## 1. Summary callout

Start immediately with this Markdown callout and replace the placeholder with one self-contained paragraph.

> [!summary]
> Summary here

Write three or four sentences.
1. Open with the **specific research question**, capability or relationship under investigation.
2. Say what the authors built, measured, compared or analyzed. Identify the key mechanism, data or study design needed to understand the result.
3. Give the **main takeaway** in direct answer to the question. If the contribution lies in a method, explain how it works and what it enables. If the paper uncovers a behavior, state the relationship and the conditions in which it occurs.
4. Include a qualification, trade-off or secondary result only if it changes the interpretation.

Bold the central question and takeaway. Italicize important named concepts, metrics, methods or datasets on first mention. Include a number when it conveys useful scale. Keep background motivation, lists of model names and secondary comparisons out of the callout.

## 2. Bibliographic information

After a blank line, give the paper's title as the only H1. Use one line per available field, with a bold label. Include **Authors** in publication order, **Venue** with year, and **Code**, **Paper** and **Project** links when reliably supplied. Include affiliations in parentheses where they clarify authorship. Identify preprints accurately. Omit unknown fields and empty labels.

## 3. Key Concepts

Use the heading "## Key Concepts" if explanations are needed. Give each term a bullet with the **term in bold** followed by a short explanation of its meaning and role in this paper. Expand unfamiliar abbreviations. Cover specialized methods, datasets, measures or theoretical concepts needed to follow the argument. Three to ten entries usually suffice. Skip a glossary of generic terms and omit this section if it adds nothing.

## 4. Methodology

Use the heading "## Methodology". Begin with a short list of the relevant study materials and resources. Use bold labels such as **Models**, **Datasets**, **Participants**, **Baselines** and **Metrics** where appropriate. Include versions, sample sizes, splits, annotation procedures and comparison groups when reported. Write named datasets as Obsidian links, for example [[Dataset name]]. Explain uncommon metrics in one sentence each without formulas.

Describe the procedure chronologically in a numbered list. Begin each step with a short **bold title**, then explain in complete sentences what went in, what was done, why it was done and what came out. For distinct phases, use H3 subheadings and a separate numbered procedure under each. Use nested steps when useful. Keep a single procedure together.

Give enough detail to follow the design without the source. Where relevant, cover sampling, instruments, prompting, training, experimental conditions, controls, comparisons, human evaluation, ablations and analysis. Include hardware or implementation details only when they affect interpretation or reproducibility.

## 5. Findings and contributions

Use the heading "## Findings & Contributions". Lead with the substantive result of each analysis in a complete sentence. Then give the minimum numbers needed to show the size of the effect or an important exception. Name the metric, comparison and condition. Distinguish absolute points from relative percentages. Use a compact table for several essential comparisons.

Explain what changed when a component was removed, what the comparison supports, when the method worked, and where an expected improvement failed to materialize. Mention robustness checks, failure cases and differences across groups or datasets when they change the conclusion. Separate the findings from the concrete contribution to existing understanding, methods or resources.

## 6. Limitations

Use the heading "## Limitations". Distinguish limitations the authors acknowledge from additional limitations evident in the study design. Explain which conclusions each limitation weakens. Consider sampling and coverage, missing controls, confounding, evaluation quality, statistical uncertainty, causal claims, generalization and reproducibility where relevant. Keep this brief when the evidence warrants few qualifications.

## 7. Research opportunities

Include "## Research Opportunities" only when a specific finding, unresolved discrepancy or methodological limitation suggests a concrete follow-up. Identify the observation, why it matters, a precise research question and how a comparison or study could answer it. Clearly identify this as a possible next study. Omit generic future work and any assumed connection to a reader's interests.

# Writing and formatting

Use direct, natural language. Prefer concrete nouns, complete sentences and short explanations over shorthand, long strings of acronyms and parenthetical score lists. Explain enough to make each step understandable. Avoid unnecessary repetition, generic introductions, praise and speculation.

Use Markdown with the requested headings, inline LaTeX ($x$), display LaTeX ($$y=Wx$$) and inline code for literal tokens or markup. Return only the literature note. Omit YAML frontmatter, a preamble, a closing message and any code fence around the response.`;

/** Instructions file: strips YAML frontmatter and Obsidian %% comments %%. */
export function instructionsFromFile(content: string): string {
	return content
		.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n?/, "")
		.replace(/%%[\s\S]*?%%/g, "")
		.trim();
}
export function buildMessages(
	instructions: string,
	paper: Paper,
	text: string,
	truncated: boolean,
): ChatMessage[] {
	const header = [
		`Title: ${paper.title}`,
		paper.authors.length ? `Authors: ${paper.authors.join(", ")}` : "",
		paper.year ? `Year: ${paper.year}` : "",
		paper.url ? `URL: ${paper.url}` : "",
	]
		.filter(Boolean)
		.join("\n");
	const paperText = `\n\nFull text of the paper${truncated ? " (cut off because of its length)" : ""}:\n\n${text}`;
	// Instructions with a {{pdf_markdown}} placeholder (the user's own template format) get the paper inline.
	if (instructions.includes("{{pdf_markdown}}")) {
		return [{ role: "user", content: instructions.split("{{pdf_markdown}}").join(paperText) }];
	}
	return [
		{ role: "system", content: instructions },
		{
			role: "user",
			content:
				`${header}\n\n` +
				`Full text of the paper${truncated ? " (cut off because of its length)" : ""}:\n\n${text}`,
		},
	];
}

/** Models sometimes wrap the whole answer in a code fence despite instructions. */
export function cleanAnswer(answer: string): string {
	const trimmed = answer.trim();
	const fenced = /^```(?:markdown|md)?\s*\n([\s\S]*?)\n```$/.exec(trimmed);
	return (fenced ? fenced[1] : trimmed).trim();
}
