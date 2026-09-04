/**
 * Shared dialog chrome: accent border, title, body, hint footer, timeout countdown.
 *
 * Owns no input handling — the embedding dialog routes keys and triggers
 * renders itself. The title and hint line are (re)built during `render()`, so
 * theme switches are picked up without extra invalidation bookkeeping.
 */
import {
  Container,
  Input,
  Spacer,
  Text,
  truncateToWidth,
  type Component,
  type TUI,
} from "@earendil-works/pi-tui";
import { DynamicBorder, type Theme } from "@earendil-works/pi-coding-agent";

export interface DialogFrameOptions {
  /** Dialog title. Styled at render time (theme-switch safe). */
  title: string;
  theme: Theme;
  /** Main body, rendered between title and hints. */
  content: Component;
  /** Hint line provider; re-evaluated on every render so it tracks state and theme. */
  hints: () => string;
  /** Optional extra rows above the hint line (e.g., an input). */
  extra?: Component | undefined;
  /** TUI instance, needed to re-render the countdown each second. */
  tui?: TUI | undefined;
  /** Auto-cancel countdown in milliseconds. */
  timeoutMs?: number | undefined;
  /** Called when the countdown expires. */
  onTimeout?: (() => void) | undefined;
}

export class DialogFrame extends Container {
  private readonly opts: DialogFrameOptions;
  private readonly titleText = new Text("", 1, 0);
  private readonly hintsText = new Text("", 1, 0);
  private extra?: Component | undefined;
  private countdownTimer?: ReturnType<typeof setInterval> | undefined;
  private remainingSeconds?: number | undefined;

  constructor(opts: DialogFrameOptions) {
    super();
    this.opts = opts;
    this.extra = opts.extra;
    this.rebuild();
    if (opts.timeoutMs !== undefined && opts.timeoutMs > 0) {
      this.startCountdown(opts.timeoutMs);
    }
  }

  /** Replace the extra rows above the hint footer. */
  setExtra(component: Component | undefined): void {
    if (component === this.extra) return;
    this.extra = component;
    this.rebuild();
  }

  dispose(): void {
    if (this.countdownTimer !== undefined) {
      clearInterval(this.countdownTimer);
      this.countdownTimer = undefined;
    }
  }

  private startCountdown(timeoutMs: number): void {
    const deadline = Date.now() + timeoutMs;
    this.remainingSeconds = Math.ceil(timeoutMs / 1000);
    const timer = setInterval(() => {
      const remaining = Math.ceil((deadline - Date.now()) / 1000);
      if (remaining <= 0) {
        this.dispose();
        this.remainingSeconds = undefined;
        this.opts.onTimeout?.();
        return;
      }
      if (remaining !== this.remainingSeconds) {
        this.remainingSeconds = remaining;
        this.opts.tui?.requestRender();
      }
    }, 200);
    timer.unref?.();
    this.countdownTimer = timer;
  }

  private rebuild(): void {
    this.clear();
    this.addChild(new Spacer(1));
    this.addChild(new DynamicBorder((s: string) => this.opts.theme.fg("accent", s)));
    this.addChild(this.titleText);
    this.addChild(new Spacer(1));
    this.addChild(this.opts.content);
    if (this.extra !== undefined) this.addChild(this.extra);
    this.addChild(new Spacer(1));
    this.addChild(this.hintsText);
    this.addChild(new DynamicBorder((s: string) => this.opts.theme.fg("accent", s)));
  }

  override render(width: number): string[] {
    const title = this.opts.theme.fg("accent", this.opts.theme.bold(this.opts.title));
    const suffix =
      this.remainingSeconds !== undefined
        ? this.opts.theme.fg("dim", ` (${this.remainingSeconds}s)`)
        : "";
    this.titleText.setText(title + suffix);
    this.hintsText.setText(this.opts.hints());
    return super.render(width);
  }
}

/** Persistent note row: caption line (re-evaluated each render) above an Input.
 *
 * The caller controls visibility (frame extra slot) and focus; the row renders
 * its caption and the input's current text fresh on every render, so an
 * unfocused note still shows its text — "everything visible is the answer".
 */
export class NoteRow extends Container {
  private readonly captionText = new Text("", 1, 0);
  private readonly input: Input;
  private captionFn: () => string;
  private themeRef: Theme;

  constructor(
    caption: () => string,
    theme: Theme,
    input: Input,
  ) {
    super();
    this.captionFn = caption;
    this.themeRef = theme;
    this.input = input;
    this.addChild(this.captionText);
    this.addChild(input);
  }

  override render(width: number): string[] {
    // Unfocused note: render the text plain, without the blocky caret —
    // upstream Input draws its reverse-video cursor even when unfocused, and
    // an unfocused note must not advertise a text-entry position.
    if (!this.input.focused) {
      const lines = [truncateToWidth(this.themeRef.fg("muted", this.captionFn()), width)];
      const value = this.input.getValue();
      if (value !== "") lines.push(truncateToWidth(this.themeRef.fg("dim", `> ${value}`), width));
      return lines;
    }
    this.captionText.setText(this.themeRef.fg("muted", this.captionFn()));
    return super.render(width);
  }
}
