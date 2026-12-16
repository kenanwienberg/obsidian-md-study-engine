import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import {
  type Session,
  computeSessionScore,
  parseReview,
  parseSession,
} from "../src/formats";

const EXAMPLES = resolve(__dirname, "examples");

describe("parseReview & computeSessionScore", () => {
  it("parses review_valid.md against session_valid.md with full parity", () => {
    const session = parseSession(readFileSync(resolve(EXAMPLES, "session_valid.md"), "utf-8"));
    const reviewPath = resolve(EXAMPLES, "review_valid.md");
    const review = parseReview(readFileSync(reviewPath, "utf-8"), reviewPath, session);

    expect(review.sessionId).toBe("2026-12-16_1803_web-sec-01");
    expect(review.reviewedBy).toBe("Claude");
    expect(review.date).toBe("2026-12-16");
    expect(review.overallPointsText).toBe("2 / 5");
    expect(review.overallMd).toContain("Core security intuition");
    expect(review.notices).toHaveLength(0);

    // MC entry without points is valid (points = null)
    const e1 = review.entries["2026-12-16_1803_web-sec-01#001"]!;
    expect(e1.points).toBeNull();
    expect(e1.errorTypes).toEqual(["wrong-reference"]);
    expect(e1.feedbackMd).toContain("HttpOnly");

    // Free-text entry
    const e2 = review.entries["2026-12-16_1803_web-sec-01#002"]!;
    expect(e2.points).toBe(2);
    expect(e2.errorTypes).toEqual(["missing-reference", "shallow-analysis"]);
    expect(e2.feedbackMd).toContain("**Reference missing.**");

    // Recommendations + trailing backtick tags
    expect(review.recommendations).toHaveLength(3);
    expect(review.recommendations[0]!.tags).toEqual(["csrf", "auth"]);
    expect(review.recommendations[0]!.text).not.toContain("`csrf`");
    expect(review.recommendations[1]!.tags).toEqual(["cookies"]);
    expect(review.recommendations[2]!.tags).toEqual(["csrf"]);

    // Combined score: MC 0/1 + Free 2/4 = 2/5 (40%)
    const score = computeSessionScore(session, review);
    expect(score.earnedPoints).toBe(2);
    expect(score.maxPoints).toBe(5);
    expect(score.percent).toBe(40);
    expect(score.isFullyGraded).toBe(true);
  });

  it("fault-tolerantly skips invalid entries with notices while keeping valid ones", () => {
    const session: Session = {
      sessionId: "2026-12-16_1803_test",
      quizId: "test",
      quizTitle: "Test",
      mode: "exam",
      status: "submitted",
      startedAt: "2026-12-16T18:03:00+01:00",
      submittedAt: "2026-12-16T18:20:00+01:00",
      timeMin: null,
      overtimeS: null,
      durationS: null,
      appVersion: "0.2.1",
      formatVersion: 1,
      reported: [],
      path: null,
      answers: [
        {
          answerId: "2026-12-16_1803_test#001",
          questionId: "test-001",
          type: "free",
          maxPoints: 4,
          questionCopyMd: "Q1",
          tags: [],
          reference: null,
          durationS: null,
          answerText: "A1",
          selected: [],
          correct: [],
          result: null,
          selfRating: null,
          guessed: false,
          solutionMd: "S1",
          rubricMd: null,
        },
        {
          answerId: "2026-12-16_1803_test#002",
          questionId: "test-002",
          type: "free",
          maxPoints: 4,
          questionCopyMd: "Q2",
          tags: [],
          reference: null,
          durationS: null,
          answerText: "A2",
          selected: [],
          correct: [],
          result: null,
          selfRating: null,
          guessed: false,
          solutionMd: "S2",
          rubricMd: null,
        },
        {
          answerId: "2026-12-16_1803_test#003",
          questionId: "test-003",
          type: "free",
          maxPoints: 4,
          questionCopyMd: "Q3",
          tags: [],
          reference: null,
          durationS: null,
          answerText: "A3",
          selected: [],
          correct: [],
          result: null,
          selfRating: null,
          guessed: false,
          solutionMd: "S3",
          rubricMd: null,
        },
      ],
    };

    const text = `---
exam: review
format: 1
session_id: 2026-12-16_1803_test
date: 2026-12-16
---

## 2026-12-16_1803_test#999
- points: 2

### Feedback
Unknown answer ID.

## 2026-12-16_1803_test#001
- points: 5

### Feedback
Too many points.

## 2026-12-16_1803_test#002
- error_types: missing-reference

### Feedback
Forgot points.

## 2026-12-16_1803_test#003
- points: 3
- error_types: missing-reference

### Feedback
Valid entry.
`;

    const review = parseReview(text, null, session);
    const kinds = new Set(review.notices.map((n) => n.kind));
    expect(kinds).toEqual(new Set(["unknown_answer_id", "invalid_points", "missing_points"]));
    expect(Object.keys(review.entries)).toEqual(["2026-12-16_1803_test#003"]);
    expect(review.entries["2026-12-16_1803_test#003"]!.points).toBe(3);

    const score = computeSessionScore(session, review);
    expect(score.isFullyGraded).toBe(false);
    expect(score.openGradedCount).toBe(1);
    expect(score.openTotalCount).toBe(3);
  });

  it("handles tolerant Markdown formatting, comma decimals, fractions, and legacy German reviews", () => {
    const legacyReview = `---
lernapp: bewertung
format: 1
sitzung_id: 2026-12-14_1945_it-sec
bewertet_von: Claude
datum: 2026-12-14
---

## Gesamtbewertung
- **punkte**: 3,5 / 5
Gute Grundlagen, aber Details fehlen.

## \`2026-12-14_1945_it-sec#001\`
- **punkte**: 2,5
- \`fehlertypen\`: begruendung-fehlt, norm-fehlt

### Feedback
Solider Ansatz, aber **Begründung** unvollständig.

## 2026-12-14_1945_it-sec#002
- punkte: 1/1

### Feedback
Treffend erklärt.

## Empfehlungen
1. Prüfschema für Risikoanalyse üben. \`bsi\` \`risiko\`

## Fragenkorrekturen
- \`q-001\`: Formulierung präzisieren.

## Neue Fehlertypen
- neuer-typ: Beispielbeschreibung
`;

    const review = parseReview(legacyReview);
    expect(review.sessionId).toBe("2026-12-14_1945_it-sec");
    expect(review.reviewedBy).toBe("Claude");
    expect(review.overallPointsText).toBe("3,5 / 5");
    expect(review.overallMd).toBe("Gute Grundlagen, aber Details fehlen.");
    expect(review.entries["2026-12-14_1945_it-sec#001"]!.points).toBe(2.5);
    expect(review.entries["2026-12-14_1945_it-sec#001"]!.errorTypes).toEqual([
      "begruendung-fehlt",
      "norm-fehlt",
    ]);
    expect(review.entries["2026-12-14_1945_it-sec#002"]!.points).toBe(1);
    expect(review.recommendations[0]!.tags).toEqual(["bsi", "risiko"]);
    expect(review.questionCorrections[0]!.questionId).toBe("q-001");
    expect(review.newErrorTypes[0]!.slug).toBe("neuer-typ");
  });
});

describe("shared grading policy", () => {
  function sample() {
    const session = parseSession(readFileSync(resolve(EXAMPLES, "session_valid.md"), "utf8"));
    const [mc, card] = session.answers;
    Object.assign(mc!, { selected: ["D"], result: "correct" });
    Object.assign(card!, { type: "card", maxPoints: 1, answerText: "  " });
    return session;
  }

  it("counts a blank exam card as zero and excludes it from practice", () => {
    const session = sample();
    expect(computeSessionScore(session)).toMatchObject({
      earnedPoints: 1, maxPoints: 2, percent: 50, openTotalCount: 0,
      isFullyGraded: true, blankExamCards: 1, pendingAnswerIds: [],
    });
    session.mode = "practice";
    expect(computeSessionScore(session)).toMatchObject({
      earnedPoints: 1, maxPoints: 1, percent: 100, skippedCards: 1, isFullyGraded: true,
    });
    session.answers.shift();
    expect(computeSessionScore(session)).toMatchObject({
      earnedPoints: 0, maxPoints: 0, percent: null, isFullyGraded: true,
    });
  });

  it("requires a review for answered cards and blank free responses", () => {
    const session = sample();
    const card = session.answers[1]!;
    card.answerText = "An answer";
    const pending = { pendingAnswerIds: [card.answerId], isFullyGraded: false, percent: null, gradedMaxPoints: 1 };
    expect(computeSessionScore(session)).toMatchObject(pending);
    card.type = "free";
    card.answerText = null;
    expect(computeSessionScore(session)).toMatchObject(pending);
  });

  it("never credits a blank card even when a review supplies points", () => {
    const session = sample();
    const review = parseReview(readFileSync(resolve(EXAMPLES, "review_valid.md"), "utf8"), null, session);
    expect(review.notices[0]?.kind).toBe("invalid_points");
    expect(computeSessionScore(session, review).percent).toBe(50);
  });

  it("separates missing auto-grades from work for the agent", () => {
    const session = sample();
    session.answers[0]!.result = null;
    expect(computeSessionScore(session)).toMatchObject({
      unresolvedMcIds: [session.answers[0]!.answerId], pendingAnswerIds: [],
      mcTotal: 0, isFullyGraded: false, percent: null, gradedMaxPoints: 1,
    });
  });
});
