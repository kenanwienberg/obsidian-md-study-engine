import { describe, expect, it } from "vitest";
import {
  type ExamDateCandidate,
  countdownState,
  daysUntil,
  examDateOverride,
  formatCountdown,
  localIsoDate,
  parseExamDate,
  parseExamTime,
  pickExamDate,
  resolveExamDate,
  sanitizeExamDateOverrides,
} from "../src/formats";

// Local noon, so the "today" calendar day is unambiguous in every time zone.
const TODAY = new Date(2026, 11, 16, 12, 0);

function cand(date: string, path: string, depth = 0, time: string | null = null): ExamDateCandidate {
  return { date, path, depth, time };
}

describe("parseExamDate", () => {
  it("accepts strict YYYY-MM-DD strings that name a real day", () => {
    expect(parseExamDate("2027-06-17")).toBe("2027-06-17");
    expect(parseExamDate("  2028-02-29 ")).toBe("2028-02-29");
  });

  it("rejects impossible days and other shapes", () => {
    expect(parseExamDate("2027-02-30")).toBeNull();
    expect(parseExamDate("2027-02-29")).toBeNull();
    expect(parseExamDate("2027-13-01")).toBeNull();
    expect(parseExamDate("2027-00-10")).toBeNull();
    expect(parseExamDate("2027-06-00")).toBeNull();
    expect(parseExamDate("2027-6-17")).toBeNull();
    expect(parseExamDate("17.06.2027")).toBeNull();
    expect(parseExamDate("2027-06-17T09:00")).toBeNull();
    expect(parseExamDate("")).toBeNull();
    expect(parseExamDate(20270617)).toBeNull();
    expect(parseExamDate(null)).toBeNull();
    expect(parseExamDate(undefined)).toBeNull();
  });

  it("reads Date objects by their UTC calendar day", () => {
    expect(parseExamDate(new Date(Date.UTC(2027, 5, 17)))).toBe("2027-06-17");
    expect(parseExamDate(new Date(Date.UTC(2027, 5, 17, 23, 59)))).toBe("2027-06-17");
    expect(parseExamDate(new Date(Number.NaN))).toBeNull();
  });
});

describe("parseExamTime", () => {
  it("normalizes clock times and ignores the rest", () => {
    expect(parseExamTime("9:00")).toBe("09:00");
    expect(parseExamTime("14:30")).toBe("14:30");
    expect(parseExamTime("24:00")).toBeNull();
    expect(parseExamTime("morning")).toBeNull();
    expect(parseExamTime(540)).toBeNull();
  });
});

describe("daysUntil", () => {
  it("counts calendar days from the local date", () => {
    expect(daysUntil("2026-12-16", TODAY)).toBe(0);
    expect(daysUntil("2026-12-17", TODAY)).toBe(1);
    expect(daysUntil("2026-12-15", TODAY)).toBe(-1);
    expect(daysUntil("2027-06-17", TODAY)).toBe(183);
  });

  it("ignores the time of day", () => {
    expect(daysUntil("2026-12-17", new Date(2026, 11, 16, 0, 1))).toBe(1);
    expect(daysUntil("2026-12-17", new Date(2026, 11, 16, 23, 59))).toBe(1);
  });

  it("is not shifted by daylight-saving switches", () => {
    // Late evening before the spring and autumn switch (EU dates; harmless elsewhere).
    expect(daysUntil("2027-03-29", new Date(2027, 2, 27, 23, 30))).toBe(2);
    expect(daysUntil("2027-11-01", new Date(2027, 9, 30, 23, 30))).toBe(2);
    expect(localIsoDate(new Date(2027, 2, 28, 3, 0))).toBe("2027-03-28");
  });
});

describe("countdownState / formatCountdown", () => {
  it("maps days left to urgency states", () => {
    expect(countdownState(null)).toBe("unset");
    expect(countdownState(-1)).toBe("past");
    expect(countdownState(0)).toBe("today");
    expect(countdownState(1)).toBe("urgent");
    expect(countdownState(3)).toBe("urgent");
    expect(countdownState(4)).toBe("soon");
    expect(countdownState(14)).toBe("soon");
    expect(countdownState(15)).toBe("calm");
  });

  it("formats short labels", () => {
    expect(formatCountdown({ daysLeft: null })).toBe("Set exam date");
    expect(formatCountdown({ daysLeft: 0 })).toBe("Today");
    expect(formatCountdown({ daysLeft: 1 })).toBe("Tomorrow");
    expect(formatCountdown({ daysLeft: 42 })).toBe("42d left");
    expect(formatCountdown({ daysLeft: -3 })).toBe("3d ago");
  });
});

describe("pickExamDate", () => {
  it("returns null without candidates", () => {
    expect(pickExamDate([], TODAY)).toBeNull();
  });

  it("prefers direct child notes over nested ones", () => {
    const picked = pickExamDate(
      [cand("2027-01-10", "M/notes/old.md", 1), cand("2027-06-17", "M/Klausur.md", 0)],
      TODAY,
    );
    expect(picked?.path).toBe("M/Klausur.md");
  });

  it("falls back to nested notes when no direct child has a date", () => {
    const picked = pickExamDate([cand("2027-02-01", "M/a/b.md", 2), cand("2027-03-01", "M/a.md", 1)], TODAY);
    expect(picked?.path).toBe("M/a.md");
  });

  it("takes the earliest upcoming date, counting today", () => {
    const picked = pickExamDate(
      [
        cand("2027-07-01", "M/retake.md"),
        cand("2026-12-01", "M/old.md"),
        cand("2026-12-16", "M/today.md"),
        cand("2027-06-17", "M/main.md"),
      ],
      TODAY,
    );
    expect(picked?.path).toBe("M/today.md");
  });

  it("shows the most recent past date when all passed", () => {
    const picked = pickExamDate(
      [cand("2026-07-01", "M/a.md"), cand("2026-11-30", "M/b.md"), cand("2026-02-01", "M/c.md")],
      TODAY,
    );
    expect(picked?.date).toBe("2026-11-30");
  });
});

describe("resolveExamDate", () => {
  const notes = [cand("2027-06-17", "Wirtschaftsrecht/Klausur Wirtschaftsrecht.md", 0, "09:00")];

  it("uses the note's exam_date without an override", () => {
    expect(resolveExamDate("Wirtschaftsrecht", {}, notes, TODAY)).toEqual({
      date: "2027-06-17",
      time: "09:00",
      source: "note",
      notePath: "Wirtschaftsrecht/Klausur Wirtschaftsrecht.md",
      daysLeft: 183,
      state: "calm",
    });
  });

  it("lets a valid override win, keyed by the normalized folder", () => {
    const info = resolveExamDate("/Wirtschaftsrecht/", { Wirtschaftsrecht: "2026-12-20" }, notes, TODAY);
    expect(info).toMatchObject({ date: "2026-12-20", source: "override", notePath: null, time: null });
    expect(info.daysLeft).toBe(4);
    expect(info.state).toBe("soon");
  });

  it("ignores an invalid override and falls back to notes", () => {
    const info = resolveExamDate("Wirtschaftsrecht", { Wirtschaftsrecht: "2027-02-30" }, notes, TODAY);
    expect(info.source).toBe("note");
  });

  it("is unset without override and notes", () => {
    expect(resolveExamDate("M", {}, [], TODAY)).toEqual({
      date: null,
      time: null,
      source: null,
      notePath: null,
      daysLeft: null,
      state: "unset",
    });
  });

  it("supports the vault root subject and ignores inherited object keys", () => {
    expect(examDateOverride("", { "": "2027-01-05" })).toBe("2027-01-05");
    expect(examDateOverride("toString", {})).toBeNull();
  });
});

describe("sanitizeExamDateOverrides", () => {
  it("keeps valid dates under normalized keys", () => {
    expect(
      sanitizeExamDateOverrides({
        "Fall 2026/Algorithms/": "2027-02-10",
        "\\Recht\\\\Wirtschaftsrecht": " 2027-06-17 ",
        "": "2027-01-05",
        Bad: "2027-02-30",
        Num: 5,
      }),
    ).toEqual({
      "Fall 2026/Algorithms": "2027-02-10",
      "Recht/Wirtschaftsrecht": "2027-06-17",
      "": "2027-01-05",
    });
  });

  it("returns an empty map for anything that is not a plain object", () => {
    expect(sanitizeExamDateOverrides(undefined)).toEqual({});
    expect(sanitizeExamDateOverrides(null)).toEqual({});
    expect(sanitizeExamDateOverrides(["2027-01-01"])).toEqual({});
    expect(sanitizeExamDateOverrides("2027-01-01")).toEqual({});
  });
});

describe("parseExamMinutes", () => {
  it("reads exam_minutes, then dauer_min, then an exam_time range", async () => {
    const { parseExamMinutes, parseExamTime } = await import("../src/formats");
    expect(parseExamMinutes({ exam_minutes: 90, dauer_min: 120 })).toBe(90);
    expect(parseExamMinutes({ dauer_min: 120 })).toBe(120);
    expect(parseExamMinutes({ dauer_min: "60" })).toBe(60);
    expect(parseExamMinutes({ exam_time: "09:00–11:00" })).toBe(120);
    expect(parseExamMinutes({ exam_time: "9:00 - 10:30 Uhr" })).toBe(90);
    expect(parseExamMinutes({ exam_time: "09:00" })).toBeNull();
    expect(parseExamMinutes({ exam_time: "11:00–09:00" })).toBeNull();
    expect(parseExamMinutes({ exam_minutes: 0 })).toBeNull();
    expect(parseExamMinutes({ exam_minutes: "lots" })).toBeNull();
    expect(parseExamMinutes(undefined)).toBeNull();
    expect(parseExamTime("09:00–11:00")).toBe("09:00");
  });
});
