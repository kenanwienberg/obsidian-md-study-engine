import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import {
  type Session,
  createSessionFromQuiz,
  detectDocumentType,
  deterministicShuffleOrder,
  gradeMcAnswers,
  parseQuiz,
  parseSession,
  writeSession,
} from "../src/formats";

const EXAMPLES = resolve(__dirname, "examples");

describe("session parser and writer", () => {
  it("round-trips session_valid.md with byte-identical UTF-8 output", () => {
    const path = resolve(EXAMPLES, "session_valid.md");
    const originalBytes = readFileSync(path);
    const originalText = originalBytes.toString("utf-8");

    const session = parseSession(originalText, path);
    expect(session.sessionId).toBe("2026-12-16_1803_web-sec-01");
    expect(session.status).toBe("submitted");
    expect(session.answers).toHaveLength(2);
    expect(session.answers[0]!.selected).toEqual(["A"]);
    expect(session.answers[0]!.correct).toEqual(["D"]);
    expect(session.answers[0]!.result).toBe("incorrect");
    expect(session.answers[1]!.answerText).toBe(
      "unpredictable token per session\n" +
        "validated on POST requests\n" +
        "\n" +
        "attacker cannot read it from another origin",
    );

    const rewrittenText = writeSession(session);
    expect(Buffer.from(rewrittenText, "utf-8").equals(originalBytes)).toBe(true);
  });

  it("losslessly round-trips complex free-text, blockquotes, code blocks, flashcards, and reports", () => {
    const trickyFreetext =
      "## Heading inside free-text\n" +
      "### Subsection inside free-text\n" +
      "\n" +
      "> A user blockquote starting with >\n" +
      "> > Nested blockquote\n" +
      "\n" +
      "```python\n" +
      "## Comment\n" +
      "def verify():\n" +
      "    return True\n" +
      "```\n" +
      "\n" +
      "Closing line with special characters: äöüß €.";

    const session: Session = {
      sessionId: "2026-12-16_1900_web-sec-01",
      quizId: "web-sec-01",
      quizTitle: "Web Security: Special Chars & Test",
      mode: "exam",
      status: "submitted",
      startedAt: "2026-12-16T19:00:00+01:00",
      submittedAt: "2026-12-16T19:22:30+01:00",
      timeMin: 20,
      overtimeS: 150,
      durationS: 1350,
      appVersion: "0.1.0",
      formatVersion: 1,
      path: null,
      answers: [
        {
          answerId: "2026-12-16_1900_web-sec-01#001",
          questionId: "q-001",
          type: "mc",
          tags: ["security", "http"],
          maxPoints: 1,
          reference: null,
          durationS: null,
          answerText: null,
          selected: ["A", "C"],
          correct: ["A", "C"],
          result: "correct",
          selfRating: null,
          guessed: true,
          questionCopyMd: "Select all true statements:\n\nA. One\nB. Two\nC. Three",
          solutionMd: null,
          rubricMd: null,
        },
        {
          answerId: "2026-12-16_1900_web-sec-01#002",
          questionId: "q-002",
          type: "free",
          tags: ["csrf"],
          maxPoints: 4,
          reference: "OWASP CSRF",
          durationS: null,
          selected: [],
          correct: [],
          result: null,
          selfRating: null,
          guessed: false,
          questionCopyMd: "Explain the workflow.",
          answerText: trickyFreetext,
          solutionMd: "1. Generate\n2. Bind\n3. Validate",
          rubricMd: "- 1 pt per step",
        },
        {
          answerId: "2026-12-16_1900_web-sec-01#003",
          questionId: "q-003",
          type: "free",
          tags: ["csrf"],
          maxPoints: 2,
          reference: null,
          durationS: null,
          selected: [],
          correct: [],
          result: null,
          selfRating: null,
          guessed: false,
          questionCopyMd: "Unanswered question?",
          answerText: null,
          solutionMd: "Reference",
          rubricMd: null,
        },
        {
          answerId: "2026-12-16_1900_web-sec-01#004",
          questionId: "q-004",
          type: "card",
          tags: ["tls"],
          maxPoints: 1,
          reference: null,
          durationS: null,
          selected: [],
          correct: [],
          result: null,
          selfRating: null,
          guessed: false,
          questionCopyMd: "What does PFS guarantee?",
          answerText: "Past traffic stays safe if the long-term key leaks because of ECDHE.",
          solutionMd: "Ephemeral key exchange prevents retrospective decryption.",
          rubricMd: null,
        },
      ],
      reported: [
        {
          questionId: "q-002",
          reason: "unclear",
          comment: "Time window not specified in prompt",
        },
      ],
    };

    const firstOutput = writeSession(session);
    expect(firstOutput).toContain("format: 1");
    expect(firstOutput).toContain("overtime_s: 150");
    expect(firstOutput).toContain("duration_s: 1350");
    expect(firstOutput).toContain("> _(no answer)_");
    expect(firstOutput).toContain("answered `type: card`");

    const parsed = parseSession(firstOutput);
    expect(parsed.formatVersion).toBe(1);
    expect(parsed.overtimeS).toBe(150);
    expect(parsed.durationS).toBe(1350);
    expect(parsed.answers[0]!.selected).toEqual(["A", "C"]);
    expect(parsed.answers[0]!.guessed).toBe(true);
    expect(parsed.answers[1]!.answerText).toBe(trickyFreetext);
    expect(parsed.answers[2]!.answerText).toBeNull();
    expect(parsed.answers[3]!.answerText).toBe(
      "Past traffic stays safe if the long-term key leaks because of ECDHE.",
    );
    expect(parsed.reported).toEqual(session.reported);

    const secondOutput = writeSession(parsed);
    expect(secondOutput).toBe(firstOutput);
  });

  it("creates a session from a parsed quiz and round-trips identically", () => {
    const quiz = parseQuiz(readFileSync(resolve(EXAMPLES, "quiz_valid.md"), "utf-8"));
    const session = createSessionFromQuiz(
      quiz,
      "2026-12-16_2000_web-sec-01",
      "2026-12-16T20:00:00+01:00",
      "exam",
    );

    expect(session.answers).toHaveLength(3);
    // No answer key while in progress: it is added from the quiz on submit.
    expect(session.answers.every((a) => a.correct.length === 0 && a.solutionMd === null)).toBe(true);
    expect(session.answers[0]!.questionCopyMd).toContain("A. `Secure` (HTTPS transport only)");
    expect(session.answers[0]!.questionCopyMd).toContain("D. `HttpOnly` (blocks script access)");

    const text1 = writeSession(session);
    const text2 = writeSession(parseSession(text1));
    expect(text2).toBe(text1);
  });

  it("parses legacy German session files cleanly", () => {
    const legacySession = `---
lernapp: sitzung
format: 1
sitzung_id: 2026-12-10_1400_it-sec-01
quiz_id: it-sec-01
quiz_titel: IT-Sicherheit Klausur
modus: klausur
status: abgegeben
start: 2026-12-10T14:00:00+01:00
abgabe: 2026-12-10T14:25:00+01:00
zeit_min: 30
dauer_s: 1500
---

## 2026-12-10_1400_it-sec-01#001
- frage_id: it-sec-01-001
- typ: mc
- max_punkte: 1
- gewaehlt: B, A
- richtig: A, B
- ergebnis: richtig
- geraten: ja

### Frage
Wähle alle richtigen Antworten.

## 2026-12-10_1400_it-sec-01#002
- frage_id: it-sec-01-002
- typ: frei
- max_punkte: 3

### Frage
Erkläre TLS.

### Antwort
> _(keine Antwort)_

### Musterlösung
Transport Layer Security.

## Statistik
- MC: 1 / 1 richtig
`;
    expect(detectDocumentType(legacySession)).toBe("session");
    const parsed = parseSession(legacySession);
    expect(parsed.sessionId).toBe("2026-12-10_1400_it-sec-01");
    expect(parsed.mode).toBe("exam");
    expect(parsed.status).toBe("submitted");
    expect(parsed.durationS).toBe(1500);
    expect(parsed.answers[0]!.selected).toEqual(["B", "A"]);
    expect(parsed.answers[0]!.result).toBe("correct");
    expect(parsed.answers[0]!.guessed).toBe(true);
    expect(parsed.answers[1]!.answerText).toBeNull();
  });

  it("auto-grades MC answers with exact multi-select matching", () => {
    const quiz = parseQuiz(readFileSync(resolve(EXAMPLES, "quiz_valid.md"), "utf-8"));
    const session = createSessionFromQuiz(
      quiz,
      "2026-12-16_2005_web-sec-01",
      "2026-12-16T20:05:00+01:00",
      "exam",
      "test",
      { includeAnswerKey: true },
    );
    expect(session.answers[0]!.correct).toEqual(["D"]);

    // Unanswered -> incorrect
    gradeMcAnswers(session);
    expect(session.answers[0]!.result).toBe("incorrect");

    // Exact match -> correct
    session.answers[0]!.selected = ["D"];
    gradeMcAnswers(session);
    expect(session.answers[0]!.result).toBe("correct");

    // Multi-select order-insensitive exact match vs partial match
    session.answers[0]!.correct = ["A", "C"];
    session.answers[0]!.selected = ["C", "A"];
    gradeMcAnswers(session);
    expect(session.answers[0]!.result).toBe("correct");

    session.answers[0]!.selected = ["A"];
    gradeMcAnswers(session);
    expect(session.answers[0]!.result).toBe("incorrect");
  });

  it("produces deterministic MC option shuffle orders per seed", () => {
    const orderA1 = deterministicShuffleOrder(6, "sess-1:q-001");
    const orderA2 = deterministicShuffleOrder(6, "sess-1:q-001");
    const orderB = deterministicShuffleOrder(6, "sess-2:q-001");

    expect(orderA1).toEqual(orderA2);
    expect([...orderA1].sort()).toEqual([0, 1, 2, 3, 4, 5]);
    expect(orderA1).not.toEqual(orderB);
  });
});
