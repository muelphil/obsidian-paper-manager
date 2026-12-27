/** Small UI building blocks shared by the base view and the note bar. */
import { type ButtonComponent, requireApiVersion, setIcon, setTooltip } from "obsidian";
import type { PaperManagerSettings } from "./settings";

/** Before Obsidian 1.13, destructive buttons used the mod-warning class. */
export function destructiveButton(button: ButtonComponent): ButtonComponent {
	if (requireApiVersion("1.13.0")) return button.setDestructive().setCta();
	button.buttonEl.addClass("mod-warning");
	return button;
}

/** Give inline controls the same activation keys as buttons. */
export function keyboardButton(el: HTMLElement): void {
	el.tabIndex = 0;
	el.setAttr("role", "button");
	el.addEventListener("keydown", (evt) => {
		if (evt.target !== el || (evt.key !== "Enter" && evt.key !== " ")) return;
		evt.preventDefault();
		evt.stopPropagation();
		if (!evt.repeat) el.dispatchEvent(new MouseEvent("click", {
			bubbles: true, ctrlKey: evt.ctrlKey, metaKey: evt.metaKey, shiftKey: evt.shiftKey, altKey: evt.altKey,
		}));
	});
}

/** Five clickable stars. Clicking the current rating again resets it to 0. */
export function renderStars(
	parent: HTMLElement,
	rating: number,
	onChange: (rating: number) => void,
): HTMLElement {
	const el = parent.createDiv("pm-stars");
	const paint = (value: number) => {
		el.empty();
		for (let i = 1; i <= 5; i++) {
			const star = el.createSpan({ cls: "pm-star" + (i <= value ? " is-filled" : "") });
			keyboardButton(star);
			star.setAttr("aria-pressed", String(value === i));
			setIcon(star, "star");
			star.setAttr("aria-label", `Rate ${i}`);
			star.addEventListener("click", (evt) => {
				evt.stopPropagation();
				const next = i === value ? 0 : i;
				paint(next); // optimistic; the data update re-renders anyway
				onChange(next);
			});
		}
	};
	paint(rating);
	return el;
}

export function statusColor(settings: PaperManagerSettings, status: string): string {
	return settings.statuses.find((s) => s.name === status)?.color ?? "";
}

export function renderStatusPill(
	parent: HTMLElement,
	status: string,
	settings: PaperManagerSettings,
	onClick?: (evt: MouseEvent) => void,
	tooltip = "Click to switch to the next status",
): HTMLElement {
	const pill = parent.createSpan({ cls: "pm-status-pill", text: status || "no status" });
	const color = statusColor(settings, status);
	if (color) {
		pill.addClass("has-color");
		pill.style.setProperty("--pm-status-color", color);
	}
	if (!status) pill.addClass("is-empty");
	if (onClick) {
		keyboardButton(pill);
		pill.addClass("is-clickable");
		setTooltip(pill, tooltip);
		pill.addEventListener("click", (evt) => {
			evt.stopPropagation();
			onClick(evt);
		});
	}
	return pill;
}

export function iconButton(
	parent: HTMLElement,
	icon: string,
	tooltip: string,
	onClick: (evt: MouseEvent) => void,
	label?: string,
): HTMLElement {
	const btn = parent.createEl("button", { cls: "clickable-icon pm-icon-button" });
	setIcon(btn.createSpan("pm-icon-button-icon"), icon);
	if (label) btn.createSpan({ cls: "pm-icon-button-label", text: label });
	setTooltip(btn, tooltip);
	btn.addEventListener("click", (evt) => {
		evt.stopPropagation();
		onClick(evt);
	});
	return btn;
}

const TAG_PALETTE = [
	"var(--color-red)",
	"var(--color-orange)",
	"var(--color-yellow)",
	"var(--color-green)",
	"var(--color-cyan)",
	"var(--color-blue)",
	"var(--color-purple)",
	"var(--color-pink)",
];

/** A stable color per tag: the same tag always gets the same palette entry. */
export function tagColor(tag: string): string {
	// FNV-1a; the upper bits are used because the low bits of short strings mix poorly.
	let hash = 0x811c9dc5;
	for (const ch of tag.toLowerCase()) {
		hash ^= ch.charCodeAt(0);
		hash = Math.imul(hash, 0x01000193) >>> 0;
	}
	return TAG_PALETTE[(hash >>> 16) % TAG_PALETTE.length];
}

/** Applies the tag color setting to a tag pill. */
/** A tag as shown on a pill: underscores (used instead of spaces in tag names) read as spaces. */
export function tagLabel(tag: string): string {
	return tag.replace(/_/g, " ");
}

export function styleTagPill(pill: HTMLElement, tag: string, settings: PaperManagerSettings): void {
	keyboardButton(pill);
	if (settings.tagColors !== "colored") return;
	pill.addClass("is-tinted");
	pill.style.setProperty("--pm-pill-color", tagColor(tag));
}
/**
 * Adds an "×" button to a search field (shown while it has text). It sits in a right-aligned group
 * together with any existing .pm-search-mode button. Clearing fires an input event, so the field's
 * own listeners update the results. Returns a function that re-syncs the button's visibility.
 */
export function addSearchClear(search: HTMLElement, input: HTMLInputElement): () => void {
	const right = search.createDiv("pm-search-right");
	const clear = right.createSpan({ cls: "pm-search-clear clickable-icon" });
	keyboardButton(clear);
	setIcon(clear, "x");
	setTooltip(clear, "Clear search");
	const mode = search.querySelector<HTMLElement>(".pm-search-mode");
	if (mode) {
		keyboardButton(mode);
		right.appendChild(mode);
	}
	const sync = () => clear.toggle(input.value.length > 0);
	clear.addEventListener("click", () => {
		input.value = "";
		input.dispatchEvent(new Event("input"));
		sync();
		input.focus();
	});
	input.addEventListener("input", sync);
	sync();
	// Callers that set input.value from code call this (setting value fires no input event).
	return sync;
}
