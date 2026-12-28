import type { TimerHandle, Timers } from '../signage/player/playlistController.ts';

/** A clock the test advances by hand, standing in for Android's Handler. */
export class FakeTimers implements Timers {
  private seq = 0;
  private pending = new Map<number, { at: number; fn: () => void }>();
  now = 0;

  setTimeout(fn: () => void, ms: number): TimerHandle {
    const id = ++this.seq;
    this.pending.set(id, { at: this.now + ms, fn });
    return { id };
  }

  clearTimeout(h: TimerHandle): void {
    this.pending.delete(h.id as number);
  }

  /** Run everything due within `ms`, in time order, as a real looper would. */
  advance(ms: number): void {
    const target = this.now + ms;
    for (;;) {
      const due = [...this.pending.entries()]
        .filter(([, t]) => t.at <= target)
        .sort((a, b) => a[1].at - b[1].at);
      if (due.length === 0) break;
      const [id, t] = due[0]!;
      this.pending.delete(id);
      this.now = t.at;
      t.fn();
    }
    this.now = target;
  }

  get pendingCount(): number {
    return this.pending.size;
  }

  /** Delays of everything currently scheduled, relative to now. */
  get delays(): number[] {
    return [...this.pending.values()].map(t => t.at - this.now).sort((a, b) => a - b);
  }
}
