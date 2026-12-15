import { describe, expect, it } from "vitest";
import { ExamClock, MAX_COUNTED_GAP_MS } from "../src/views/examClock";

function fakeNow(start = 1_000_000) {
  let t = start;
  return { now: () => t, advance: (ms: number) => (t += ms) };
}

describe("ExamClock", () => {
  it("counts wall-clock time, not timer ticks", () => {
    const time = fakeNow();
    const clock = new ExamClock(0, time.now);
    clock.start();
    // A throttled or paused interval timer: no reads for 90 s, then one read.
    time.advance(90_000);
    expect(clock.elapsedSeconds).toBe(90);
  });

  it("continues from the saved duration and pauses while stopped", () => {
    const time = fakeNow();
    const clock = new ExamClock(120, time.now);
    clock.start();
    time.advance(30_000);
    clock.stop();
    time.advance(600_000); // exam view closed
    expect(clock.elapsedSeconds).toBe(150);
    clock.start();
    time.advance(5_000);
    expect(clock.elapsedSeconds).toBe(155);
  });

  it("does not count a gap longer than the sleep threshold", () => {
    const time = fakeNow();
    const clock = new ExamClock(0, time.now);
    clock.start();
    time.advance(10_000);
    expect(clock.elapsedSeconds).toBe(10);
    time.advance(MAX_COUNTED_GAP_MS + 1); // device asleep overnight
    expect(clock.elapsedSeconds).toBe(10);
    time.advance(4_000);
    expect(clock.elapsedSeconds).toBe(14);
  });

  it("reset replaces the elapsed time", () => {
    const time = fakeNow();
    const clock = new ExamClock(50, time.now);
    clock.reset(7);
    expect(clock.elapsedSeconds).toBe(7);
  });
});
