/**
 * Progress dialog for a background Job: overall progress bar, one row per item with its state and a
 * live line for the running step (e.g. streaming progress). Items with sub-steps (e.g. one per paper
 * that is looked up) list them with their state; only that list scrolls. The detailed log with
 * timestamps is not shown; "Copy log" puts it on the clipboard.
 */
import { App, Modal, Notice, Setting, setIcon } from "obsidian";
import type { ItemState, Job } from "./jobs";

const ITEM_ICON: Record<ItemState, string> = {
	pending: "circle",
	review: "file-pen",
	running: "loader",
	done: "check",
	failed: "x",
	skipped: "minus",
};

function seconds(ms: number): string {
	const s = ms / 1000;
	return s < 60 ? `${s.toFixed(s < 10 ? 1 : 0)} s` : `${Math.floor(s / 60)} min ${Math.round(s % 60)} s`;
}

export class JobModal extends Modal {
	private unsubscribe: (() => void) | null = null;
	private ticker = 0;

	constructor(
		app: App,
		private job: Job,
		/** Called when the user closes a finished job with "Done". */
		private onDone: () => void = () => undefined,
	) {
		super(app);
		this.modalEl.addClass("pm-import-modal", "pm-job-modal");
	}

	onOpen(): void {
		const { job } = this;
		this.setTitle(job.title);
		const head = this.contentEl.createDiv("pm-job-head");
		const summary = head.createDiv("pm-job-summary");
		const bar = head.createDiv("pm-job-bar").createDiv("pm-job-bar-fill");
		const list = this.contentEl.createDiv("pm-job-list");
		const buttons = this.contentEl.createDiv("pm-import-buttons");

		const draw = () => {
			const count = (state: ItemState) => job.items.filter((i) => i.state === state).length;
			const total = job.items.length;
			bar.style.width = `${Math.round((job.completed / Math.max(1, total)) * 100)}%`;
			bar.toggleClass("has-failed", count("failed") > 0);
			summary.setText(
				job.finished
					? [`Finished in ${seconds(Date.now() - job.startedAt)}: ${count("done")} ${count("review") ? "written" : "done"}`, count("review") ? `${count("review")} awaiting review` : "", count("failed") ? `${count("failed")} failed` : "", count("skipped") ? `${count("skipped")} skipped` : ""]
							.filter(Boolean)
							.join(", ") + "."
					: `${job.cancelled ? "Stopping…" : "Working…"} ${job.completed} of ${total} · ${seconds(Date.now() - job.startedAt)}`,
			);

			// Only the list of sub-steps scrolls; keep its position across redraws.
			const scroll = list.querySelector(".pm-job-entries")?.scrollTop ?? 0;
			list.empty();
			job.items.forEach((item) => {
				const row = list.createDiv(`pm-job-item is-${item.state}`);
				const line = row.createDiv("pm-job-line");
				setIcon(line.createSpan("pm-job-icon"), ITEM_ICON[item.state]);
				const text = line.createDiv("pm-job-text");
				text.createDiv({ cls: "pm-job-label", text: item.label });
				const sub = item.state === "running" && item.live ? item.live : item.message;
				if (sub) text.createDiv({ cls: "pm-job-sub", text: sub });
				if (item.entries?.length) {
					const entries = row.createDiv("pm-job-entries");
					for (const e of item.entries) {
						const el = entries.createDiv(`pm-job-entry is-${e.state}`);
						setIcon(el.createSpan("pm-job-icon"), ITEM_ICON[e.state]);
						el.createSpan({ cls: "pm-job-entry-label", text: e.label });
						if (e.note) el.createSpan({ cls: "pm-job-entry-note", text: e.note });
					}
					entries.scrollTop = scroll;
				}
			});

			buttons.empty();
			const setting = new Setting(buttons);
			setting.addButton((b) =>
				b.setButtonText("Copy log").onClick(async () => {
					await navigator.clipboard.writeText(job.report());
					new Notice("Log copied.");
				}),
			);
			if (!job.finished) {
				setting
					.addButton((b) =>
						b
							.setButtonText(job.cancelled ? "Stopping…" : "Stop")
							.setDisabled(job.cancelled)
							.onClick(() => {
								job.stop();
								draw();
							}),
					)
					.addButton((b) => b.setButtonText("Run in background").setCta().onClick(() => this.close()));
			} else {
				setting.addButton((b) =>
					b
						.setButtonText("Done")
						.setCta()
						.onClick(() => {
							this.onDone();
							this.close();
						}),
				);
			}
		};
		draw();
		const ref = job.on("update", draw);
		// Elapsed times keep counting while a request is silent.
		this.ticker = window.setInterval(() => !job.finished && draw(), 1000);
		this.unsubscribe = () => job.offref(ref);
	}

	onClose(): void {
		this.unsubscribe?.();
		window.clearInterval(this.ticker);
		this.contentEl.empty();
	}
}
