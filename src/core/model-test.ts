/**
 * "Test" button for the model dropdowns in the settings. Sends three tiny requests in a row (no retries)
 * and reports for each whether and how fast the model answered, whether it reasoned despite the
 * request not to, and the exact error otherwise. Three requests, because shared endpoints fail
 * intermittently: one good answer does not prove the endpoint is reliable.
 */
import { App, Setting, setIcon } from "obsidian";
import { embed, rerank } from "./embeddings";
import { chatDetailed, resolveModel } from "./llm";
import { canStream, LlmHttpError } from "./llm-stream";
import type { PaperManagerSettings } from "./settings";

export type ModelKind = "chat" | "embedding" | "rerank";

const RUNS = 3;

/** A hint for an error, in plain words. */
function explain(e: unknown): string {
	const status = e instanceof LlmHttpError ? e.status : Number(/HTTP (\d+)/.exec(String(e))?.[1] ?? NaN);
	if (status === 401 || status === 403) return "The API key was rejected. Check the key of this endpoint.";
	if (status === 404) return "Not found: check the endpoint URL (usually ending in /v1) and the model id.";
	if (status === 429) return "Rate limited by the server. Wait a moment.";
	if (status === 502 || status === 503 || status === 504) return "The server's gateway gave up: the endpoint is overloaded or the model is down. Not a problem with your settings.";
	if (status === 0 || /no response|did not answer/.test(String(e))) return "The server accepted the connection but never answered. Usually an overloaded endpoint; with retries the plugin works around it.";
	if (status === 400 || status === 422) return "The server rejected the request; the plugin retries without optional parameters in real use.";
	return "";
}

const fmt = (s: number) => `${s.toFixed(1)} s`;

/** Adds a test button to a model setting; results appear in a box below it. */
export function addModelTest(app: App, setting: Setting, settings: PaperManagerSettings, getRef: () => string, kind: ModelKind): void {
	let box: HTMLElement | null = null;
	setting.addExtraButton((b) =>
		b
			.setIcon("activity")
			.setTooltip("Test this model: sends 3 tiny requests and reports speed, reasoning and errors")
			.onClick(async () => {
				const target = resolveModel(settings, getRef());
				box?.remove();
				box = createDiv({ cls: "pm-model-test is-running" });
				setting.settingEl.insertAdjacentElement("afterend", box);
				if (!target) {
					box.className = "pm-model-test is-warn";
					box.setText(getRef() ? "This model is not available any more: choose another one." : "Choose a model first.");
					return;
				}
				const out = box;
				const line = (text: string, icon?: string) => {
					const row = out.createDiv();
					if (icon) setIcon(row.createSpan({ cls: "pm-model-test-icon" }), icon);
					row.appendText(text);
					return row;
				};
				out.empty();
				line(`Testing ${target.model} on ${target.endpoint.name || target.endpoint.baseUrl}${kind === "chat" ? (canStream() ? " (streaming)" : " (no streaming on this device)") : ""}…`);
				let ok = 0;
				let reasoned = false;
				let note = "";
				for (let run = 1; run <= RUNS; run++) {
					const status = line(`Request ${run}: waiting…`);
					try {
						if (kind === "chat") {
							const r = await chatDetailed(app, target.endpoint, target.model, [{ role: "user", content: "Reply with the single word OK." }], {
								noReasoning: true,
								maxTokens: 64,
								retries: 0,
								allowEmpty: true,
								onProgress: (p) => status.setText(`Request ${run}: ${p.firstByte === null ? `no response yet, ${fmt(p.elapsed)}` : `receiving, ${fmt(p.elapsed)}`}`),
							});
							const reasoningTokens = r.reasoningTokens ?? Math.round(r.reasoning.length / 4);
							if (reasoningTokens > 0) reasoned = true;
							note = r.levelNote;
							status.setText(
								`Request ${run}: ` +
									(r.content.trim()
										? `answered "${r.content.trim().slice(0, 30)}" in ${fmt(r.total)}`
										: `responded in ${fmt(r.total)} but used its 64 tokens before answering`) +
									(r.firstByte !== null ? ` (first byte after ${fmt(r.firstByte)})` : "") +
									(reasoningTokens > 0 ? ` · reasoned ~${reasoningTokens} tokens` : " · no reasoning"),
							);
							ok++;
						} else {
							const t0 = performance.now();
							if (kind === "embedding") {
								const [vector] = await embed(app, target.endpoint, target.model, ["hi"]);
								status.setText(`Request ${run}: ${vector.length}-dimensional vector in ${fmt((performance.now() - t0) / 1000)}`);
							} else {
								await rerank(app, target.endpoint, target.model, "hi", ["hello", "goodbye"]);
								status.setText(`Request ${run}: scores in ${fmt((performance.now() - t0) / 1000)}`);
							}
							ok++;
						}
					} catch (e) {
						status.setText(`Request ${run} failed: ${e instanceof Error ? e.message : String(e)}`);
						const hint = explain(e);
						if (hint) line(hint);
						// Auth and not-found errors will not change on the next request.
						if (/HTTP (401|403|404)/.test(String(e))) break;
					}
				}
				if (kind === "chat" && note) line(reasoned ? `Reasoning is ON: the model reasons before answering. Setting sent: ${note}.` : `Reasoning is off. Setting sent: ${note}.`);
				line(`${ok} of ${RUNS} requests answered.`);
				out.className = `pm-model-test ${ok === RUNS && !reasoned ? "is-ok" : ok > 0 ? "is-warn" : "is-error"}`;
			}),
	);
}
