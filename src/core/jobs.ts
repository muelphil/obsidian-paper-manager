/**
 * Background jobs: long-running work over a list of items (import, later summarization) that keeps
 * running when its modal is closed. The JobManager shows progress in the status bar; clicking it
 * calls job.reopen() so the feature can show its modal again.
 */
import { Events, Plugin, setIcon } from "obsidian";
import type { ChatOptions, TraceLevel } from "./llm";
import type { StreamProgress } from "./llm-stream";

export type ItemState = "pending" | "running" | "review" | "done" | "failed" | "skipped";

export interface LogLine {
	/** Milliseconds since the job started. */
	at: number;
	text: string;
	level: TraceLevel;
}

export interface JobItem {
	label: string;
	state: ItemState;
	message: string;
	/** What happened for this item, step by step (shown when the item is expanded). */
	log: LogLine[];
	/** Live status of the running step, e.g. streaming progress. */
	live: string;
	started: number | null;
	ended: number | null;
	/** Sub-steps shown as a list under the item, e.g. one per paper that is looked up. */
	entries?: JobEntry[];
}

export interface JobEntry {
	label: string;
	state: ItemState;
	/** Short result, e.g. "in your library" or why it failed. */
	note?: string;
}

/** Live text for a streaming model answer. */
export function describeProgress(p: StreamProgress): string {
	if (p.firstByte === null) return `waiting for the model… ${p.elapsed.toFixed(0)} s (no response yet)`;
	const parts = [`receiving… ${p.elapsed.toFixed(0)} s`];
	if (p.reasoningChars) parts.push(`reasoning ~${Math.round(p.reasoningChars / 4)} tokens`);
	parts.push(`answer ~${Math.round(p.contentChars / 4)} tokens`);
	return parts.join(" · ");
}

/** Processes one item; the returned text is shown next to it. Throw to mark the item as failed. */
export type JobWorker = (index: number, job: Job) => Promise<{ state?: ItemState; message?: string } | void>;

const newItem = (label: string): JobItem => ({ label, state: "pending", message: "", log: [], live: "", started: null, ended: null });

export class Job extends Events {
	readonly items: JobItem[];
	finished = false;
	cancelled = false;
	readonly startedAt = Date.now();
	/** Aborts the model request of the running item when the user stops the job. */
	readonly abort = new AbortController();
	private pending = 0;
	/** Set by the feature: brings its UI back (called from the status bar). */
	reopen: () => void = () => undefined;

	constructor(
		readonly title: string,
		labels: string[],
		private worker: JobWorker,
	) {
		super();
		this.items = labels.map(newItem);
	}

	get completed(): number {
		return this.items.filter((i) => i.state !== "pending" && i.state !== "running").length;
	}

	get failed(): number {
		return this.items.filter((i) => i.state === "failed").length;
	}

	/** Reports progress text for the item that is currently running. */
	progress(index: number, message: string): void {
		this.items[index].message = message;
		this.trigger("update");
	}

	/** Adds a line to the item's log. */
	log(index: number, text: string, level: TraceLevel = "info"): void {
		this.items[index].log.push({ at: Date.now() - this.startedAt, text, level });
		this.update();
	}

	/** Sets the sub-steps of an item (all pending). */
	setEntries(index: number, labels: string[]): void {
		this.items[index].entries = labels.map((label) => ({ label, state: "pending" }));
		this.update();
	}

	/** Updates one sub-step of an item. */
	entry(index: number, k: number, state: ItemState, note?: string): void {
		const e = this.items[index].entries?.[k];
		if (!e) return;
		e.state = state;
		e.note = note;
		this.update();
	}

	/** Sets the item's live status line (throttled redraws). */
	live(index: number, text: string): void {
		this.items[index].live = text;
		this.update();
	}

	/** Options for chat()/chatJson() that feed this item's log and live line. */
	llm(index: number): Pick<ChatOptions, "trace" | "onProgress" | "signal"> {
		return {
			trace: (line, level) => this.log(index, line, level),
			onProgress: (p) => this.live(index, describeProgress(p)),
			signal: this.abort.signal,
		};
	}

	/** Coalesces frequent updates (streaming) into at most ~5 redraws per second. */
	private update(): void {
		if (this.pending) return;
		this.pending = window.setTimeout(() => {
			this.pending = 0;
			this.trigger("update");
		}, 200);
	}

	/** Plain-text log of the whole job, for "Copy log". */
	report(): string {
		const lines = [`${this.title} — ${new Date(this.startedAt).toLocaleString()}`];
		for (const item of this.items) {
			lines.push("", `[${item.state}] ${item.label}${item.message ? ` — ${item.message}` : ""}`);
			for (const l of item.log) lines.push(`  +${(l.at / 1000).toFixed(1)}s ${l.level === "info" ? "" : l.level.toUpperCase() + ": "}${l.text}`);
		}
		return lines.join("\n");
	}

	cancel(): void {
		this.cancelled = true;
	}

	/** Stops now: also aborts the running model request. */
	stop(): void {
		this.cancelled = true;
		this.abort.abort();
	}

	/** The first parallelUntil items run up to `parallel` at a time; the items after them run one by one. */
	parallel = 1;
	parallelUntil = 0;

	private next = 0;
	private active = 0;
	private parallelDone: () => void = () => undefined;

	/** Starts waiting parallel items while there are free slots. */
	private fill(): void {
		while (this.active < Math.max(1, this.parallel) && this.next < Math.min(this.parallelUntil, this.items.length)) {
			this.active++;
			void this.runItem(this.next++).finally(() => {
				this.active--;
				this.fill();
			});
		}
		if (this.active === 0) this.parallelDone();
	}

	/** Adds items to a running job whose items all run in parallel; free slots pick them up at once. */
	add(labels: string[]): void {
		this.items.push(...labels.map(newItem));
		this.parallelUntil = this.items.length;
		this.fill();
		this.trigger("update");
	}

	async run(): Promise<void> {
		await new Promise<void>((resolve) => {
			this.parallelDone = resolve;
			this.fill();
		});
		for (let i = this.next; i < this.items.length; i++) await this.runItem(i);
		this.finished = true;
		this.trigger("update");
		this.trigger("finished");
	}

	private async runItem(i: number): Promise<void> {
		{
			const item = this.items[i];
			if (this.cancelled) {
				item.state = "skipped";
				item.message = "cancelled";
				return;
			}
			item.state = "running";
			item.started = Date.now();
			this.trigger("update");
			try {
				const result = await this.worker(i, this);
				item.state = result?.state ?? "done";
				item.message = result?.message ?? "";
			} catch (e) {
				console.error(`Paper Manager++: ${this.title} failed for "${item.label}"`, e);
				const message = e instanceof Error ? e.message : String(e);
				item.state = this.cancelled && message === "cancelled" ? "skipped" : "failed";
				item.message = message;
				if (item.log[item.log.length - 1]?.text !== `Failed: ${message}`) item.log.push({ at: Date.now() - this.startedAt, text: message, level: item.state === "failed" ? "error" : "warn" });
			}
			item.live = "";
			item.ended = Date.now();
			this.trigger("update");
		}
	}
}

export class JobManager {
	private statusEl: HTMLElement;
	private current: Job | null = null;

	constructor(plugin: Plugin) {
		this.statusEl = plugin.addStatusBarItem();
		this.statusEl.addClass("pm-job-status", "mod-clickable");
		this.statusEl.hide();
		this.statusEl.addEventListener("click", () => {
			const job = this.current;
			if (!job) return;
			if (job.finished) this.dismiss();
			job.reopen();
		});
	}

	get running(): Job | null {
		return this.current && !this.current.finished ? this.current : null;
	}

	/** Starts the job and tracks it in the status bar. Only one job runs at a time. */
	start(job: Job, options: { show?: boolean } = {}): void {
		this.current = job;
		job.on("update", () => this.render());
		this.render();
		void job.run();
		if (options.show) job.reopen();
	}

	dismiss(): void {
		if (this.current?.finished) {
			this.current = null;
			this.statusEl.hide();
		}
	}

	private render(): void {
		const job = this.current;
		if (!job) return;
		this.statusEl.empty();
		this.statusEl.show();
		setIcon(this.statusEl.createSpan("pm-job-status-icon"), job.finished ? (job.failed ? "alert-triangle" : "check") : "loader");
		this.statusEl.toggleClass("is-running", !job.finished);
		this.statusEl.createSpan({ text: `${job.title} ${job.completed}/${job.items.length}` });
		this.statusEl.setAttr(
			"aria-label",
			job.finished
				? `${job.title} finished${job.failed ? `, ${job.failed} failed` : ""} — click to view`
				: `${job.title} is running — click to view`,
		);
	}
}
