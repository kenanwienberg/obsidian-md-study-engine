import { describe, expect, it } from "vitest";
import {
  type Answer,
  type Session,
  collectPracticedQuestionIds,
  computeCoverage,
  formatCoverage,
  isAnswered,
} from "../src/formats";

function answer(partial: Partial<Answer> & Pick<Answer, "questionId" | "type">): Answer {
  return {
    answerId: `s#${partial.questionId}`,
    questionCopyMd: "Q?",
    tags: [],
    maxPoints: 1,
    reference: null,
    durationS: null,
    answerText: null,
    selected: [],
    correct: [],
    result: null,
    selfRating: null,
    guessed: false,
    solutionMd: null,
    rubricMd: null,
    ...partial,
  };
}

function session(status: Session["status"], answers: Answer[]): Session {
  return {
    sessionId: "s",
    quizId: "q",
    quizTitle: "Q",
    mode: "exam",
    status,
    startedAt: "2026-12-01T10:00:00+01:00",
    answers,
    submittedAt: status === "submitted" ? "2026-12-01T10:20:00+01:00" : null,
    timeMin: null,
    overtimeS: null,
    durationS: null,
    appVersion: "test",
    formatVersion: 1,
    reported: [],
    path: null,
  };
}

describe("coverage", () => {
  it("counts only answered questions", () => {
    expect(isAnswered(answer({ questionId: "a", type: "mc", selected: ["B"] }))).toBe(true);
    expect(isAnswered(answer({ questionId: "a", type: "mc" }))).toBe(false);
    expect(isAnswered(answer({ questionId: "a", type: "free", answerText: "  " }))).toBe(false);
    expect(isAnswered(answer({ questionId: "a", type: "card", answerText: "x" }))).toBe(true);
  });

  it("ignores in-progress sessions", () => {
    const practiced = collectPracticedQuestionIds([
      session("submitted", [
        answer({ questionId: "a", type: "mc", selected: ["A"] }),
        answer({ questionId: "b", type: "free" }),
      ]),
      session("in_progress", [answer({ questionId: "c", type: "free", answerText: "x" })]),
    ]);
    expect([...practiced]).toEqual(["a"]);
  });

  it("summarizes a set", () => {
    const practiced = new Set(["a", "b"]);
    expect(formatCoverage(computeCoverage(["a", "b", "c"], practiced))).toBe("2/3 practiced");
    expect(formatCoverage(computeCoverage(["a", "b"], practiced))).toBe("all practiced");
    expect(formatCoverage(computeCoverage([], practiced))).toBe("0/0 practiced");
  });
});
