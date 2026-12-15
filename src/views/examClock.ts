/**
 * Gaps between two clock readings longer than this are not counted: the device was most
 * likely asleep (laptop lid closed, phone locked for a long time), not taking the exam.
 */
export const MAX_COUNTED_GAP_MS = 15 * 60 * 1000;

/**
 * Exam time measured by the wall clock instead of by counting timer ticks. Interval timers
 * are throttled or paused when Obsidian runs in the background (especially on mobile), so
 * counting ticks made the exam clock run slow.
 */
export class ExamClock {
  private elapsedMs: number;
  private lastReadingAt: number | null = null;

  constructor(
    initialSeconds = 0,
    private readonly now: () => number = () => Date.now(),
  ) {
    this.elapsedMs = Math.max(0, initialSeconds) * 1000;
  }

  get isRunning(): boolean {
    return this.lastReadingAt !== null;
  }

  /** Whole seconds elapsed, including the running stretch up to now. */
  get elapsedSeconds(): number {
    this.accrue();
    return Math.floor(this.elapsedMs / 1000);
  }

  reset(seconds: number): void {
    this.elapsedMs = Math.max(0, seconds) * 1000;
    this.lastReadingAt = this.lastReadingAt === null ? null : this.now();
  }

  start(): void {
    if (this.lastReadingAt === null) {
      this.lastReadingAt = this.now();
    }
  }

  stop(): void {
    this.accrue();
    this.lastReadingAt = null;
  }

  private accrue(): void {
    if (this.lastReadingAt === null) {
      return;
    }
    const at = this.now();
    const delta = at - this.lastReadingAt;
    if (delta > 0 && delta <= MAX_COUNTED_GAP_MS) {
      this.elapsedMs += delta;
    }
    this.lastReadingAt = at;
  }
}
