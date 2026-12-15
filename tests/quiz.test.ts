import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import {
  FormatException,
  checkQuizzesUniqueness,
  detectDocumentType,
  formatErrorToString,
  parseQuiz,
} from "../src/formats";

const EXAMPLES = resolve(__dirname, "examples");

describe("parseQuiz", () => {
  it("ignores frontmatter fields it does not know (e.g. Obsidian properties)", () => {
    const path = resolve(EXAMPLES, "quiz_valid.md");
    const text = readFileSync(path, "utf-8").replace(
      /^---\n/,
      "---\naliases: [Mock exam 1]\ncssclasses: [wide]\ncreated: 2026-12-15\n",
    );
    const quiz = parseQuiz(text, path);
    expect(quiz.quizId).toBe("web-sec-01");
    expect(quiz.questions).toHaveLength(3);
  });

  it("parses valid example quiz with full parity", () => {
    const path = resolve(EXAMPLES, "quiz_valid.md");
    const quiz = parseQuiz(readFileSync(path, "utf-8"), path);

    expect(quiz.quizId).toBe("web-sec-01");
    expect(quiz.title).toBe("Web Security Basics (Practice 1)");
    expect(quiz.tags).toEqual(["security", "http"]);
    expect(quiz.timeMin).toBe(20);
    expect(quiz.source).toBe("[[Web Security - Master Notes]]");
    expect(quiz.questions).toHaveLength(3);

    const [q1, q2, q3] = quiz.questions;
    expect(q1!.questionId).toBe("web-sec-01-001");
    expect(q1!.type).toBe("mc");
    expect(q1!.title).toBe("Session Cookie Flags");
    expect(q1!.tags).toEqual(["security", "http", "cookies", "xss"]);
    expect(q1!.reference).toBe("OWASP Session Management");
    expect(q1!.points).toBe(1.0);
    expect(q1!.shuffle).toBe(true);
    expect(q1!.options).toHaveLength(4);
    expect(q1!.options.map((o) => o.correct)).toEqual([false, false, false, true]);
    expect(q1!.explanationMd).not.toBeNull();

    expect(q2!.questionId).toBe("web-sec-01-002");
    expect(q2!.type).toBe("free");
    expect(q2!.points).toBe(4.0);
    expect(q2!.tags).toEqual(["security", "http", "csrf", "auth"]);
    expect(q2!.solutionMd).not.toBeNull();
    expect(q2!.rubricMd).not.toBeNull();

    expect(q3!.questionId).toBe("web-sec-01-003");
    expect(q3!.type).toBe("card");
    expect(q3!.title).toBeNull();
    expect(q3!.tags).toEqual(["security", "http", "tls"]);
    expect(q3!.points).toBe(1.0);
    expect(q3!.solutionMd).not.toBeNull();
  });

  it("handles Windows CRLF line endings and UTF-8 BOM identically", () => {
    const lfText = readFileSync(resolve(EXAMPLES, "quiz_valid.md"), "utf-8");
    const crlfBomText = "\ufeff" + lfText.replace(/\n/g, "\r\n");

    const qLf = parseQuiz(lfText);
    const qWin = parseQuiz(crlfBomText);

    expect(qWin.quizId).toBe(qLf.quizId);
    expect(qWin.questions).toEqual(qLf.questions);
  });

  it("reports file path, line number, and question_id on broken subsection typo", () => {
    const path = resolve(EXAMPLES, "quiz_broken_solution.md");
    let caught: unknown = null;
    try {
      parseQuiz(readFileSync(path, "utf-8"), path);
    } catch (err) {
      caught = err;
    }

    expect(caught).toBeInstanceOf(FormatException);
    const errors = (caught as FormatException).errors;
    const typoErrors = errors.filter((e) => e.message.includes("Soluton"));
    expect(typoErrors).toHaveLength(1);
    const err = typoErrors[0]!;
    expect(err.path).toBe(path);
    expect(err.line).toBe(14);
    expect(err.questionId).toBe("broken-01-001");
    const formatted = formatErrorToString(err);
    expect(formatted).toContain(path);
    expect(formatted).toContain(":14");
    expect(formatted).toContain("broken-01-001");
  });

  it("detects duplicate question_id and quiz_id across files", () => {
    const q1Text = `---
exam: quiz
quiz_id: quiz-a
title: Quiz A
---

## shared-question-001
- type: card

### Question
Question A

### Solution
Solution A
`;
    const q2Text = `---
exam: quiz
quiz_id: quiz-b
title: Quiz B
---

## shared-question-001
- type: card

### Question
Question B

### Solution
Solution B
`;
    const p1 = "quizzes/a.md";
    const p2 = "quizzes/b.md";
    const q1 = parseQuiz(q1Text, p1);
    const q2 = parseQuiz(q2Text, p2);

    const dups = checkQuizzesUniqueness([q1, q2]);
    expect(dups.has(p1)).toBe(true);
    expect(dups.has(p2)).toBe(true);
    expect(dups.get(p1)!.some((e) => e.questionId === "shared-question-001")).toBe(true);
    expect(dups.get(p2)!.some((e) => e.questionId === "shared-question-001")).toBe(true);

    const q3Text = q2Text.replace("quiz-b", "quiz-a").replace("shared-question-001", "other-001");
    const p3 = "quizzes/c.md";
    const q3 = parseQuiz(q3Text, p3);
    const dupsQid = checkQuizzesUniqueness([q1, q3]);
    expect(dupsQid.has(p1)).toBe(true);
    expect(dupsQid.has(p3)).toBe(true);
  });

  it("protects headings inside fenced code blocks (backticks and tildes)", () => {
    const text = `---
exam: quiz
format: 1
quiz_id: code-test-01
title: Markdown & Python Code Blocks
---

## code-test-01-001 – Multi – Dash – Title
- type: free
- points: 2

### Question
Explain the following Markdown and Python snippets:

\`\`\`markdown
## Not a new question
### Not a subsection
\`\`\`

~~~python
## Comment with two hashes
### Comment with three hashes
def foo():
    return 42
~~~

### Solution
Code blocks are not interpreted as quiz sections.
`;
    const quiz = parseQuiz(text);
    expect(quiz.questions).toHaveLength(1);
    expect(quiz.questions[0]!.title).toBe("Multi – Dash – Title");
    expect(quiz.questions[0]!.questionMd).toContain("## Not a new question");
    expect(quiz.questions[0]!.questionMd).toContain("### Comment with three hashes");
    expect(quiz.questions[0]!.solutionMd).toBe("Code blocks are not interpreted as quiz sections.");
  });

  it("enforces strict validation rules", () => {
    const noPoints = `---
exam: quiz
quiz_id: test-1
title: Test
---

## test-1-001
- type: free

### Question
Hello?

### Solution
World.
`;
    expect(() => parseQuiz(noPoints)).toThrowError(/points/);

    const shuffleFree = `---
exam: quiz
quiz_id: test-2
title: Test
---

## test-2-001
- type: free
- points: 1
- shuffle: no

### Question
Hello?

### Solution
World.
`;
    expect(() => parseQuiz(shuffleFree)).toThrowError(/shuffle/);

    const mcNoCorrect = `---
exam: quiz
quiz_id: test-3
title: Test
---

## test-3-001
- type: mc

### Question
Choose:

### Options
- [ ] A
- [ ] B
`;
    expect(() => parseQuiz(mcNoCorrect)).toThrowError(/at least one correct option/);

    const badFormat = `---
exam: quiz
format: 2
quiz_id: test-4
title: Test
---

## test-4-001
- type: card

### Question
A

### Solution
B
`;
    expect(() => parseQuiz(badFormat)).toThrowError(/format version/i);
  });

  it("transparently supports legacy German quiz frontmatter and sections", () => {
    const legacyGerman = `---
lernapp: quiz
quiz_id: it-recht-01
titel: IT-Recht Grundlagen
tags: [it-recht, dsgvo]
zeit_min: 30
quelle: "[[Vorlesung IT-Recht]]"
---

## it-recht-01-001 – Rechtsgrundlagen
- typ: mc
- mischen: nein
- fundstelle: Art. 6 DSGVO

### Frage
Welche Rechtsgrundlagen gelten nach Art. 6 Abs. 1 DSGVO?

### Optionen
- [x] Einwilligung
- [x] Vertragserfüllung
- [ ] Mündliche Absprache ohne Nachweis

### Erklärung
Einwilligung (lit. a) und Vertragserfüllung (lit. b) sind zentrale Rechtsgrundlagen.

## it-recht-01-002 – Fallprüfung
- typ: frei
- punkte: 3,5

### Frage
Prüfen Sie die Rechtmäßigkeit.

### Lösung
Art. 6 Abs. 1 lit. b DSGVO greift.

### Bewertung
- 2 Pkt: Norm genannt
- 1,5 Pkt: Subsumtion

## it-recht-01-003
- typ: karte

### Frage
Was bedeutet Zweckbindung?

### Lösung
Daten dürfen nur für festgelegte, eindeutige und legitime Zwecke erhoben werden.
`;
    expect(detectDocumentType(legacyGerman)).toBe("quiz");
    const quiz = parseQuiz(legacyGerman);
    expect(quiz.quizId).toBe("it-recht-01");
    expect(quiz.title).toBe("IT-Recht Grundlagen");
    expect(quiz.timeMin).toBe(30);
    expect(quiz.source).toBe("[[Vorlesung IT-Recht]]");
    expect(quiz.questions).toHaveLength(3);

    expect(quiz.questions[0]!.type).toBe("mc");
    expect(quiz.questions[0]!.shuffle).toBe(false);
    expect(quiz.questions[0]!.reference).toBe("Art. 6 DSGVO");
    expect(quiz.questions[0]!.options.filter((o) => o.correct)).toHaveLength(2);

    expect(quiz.questions[1]!.type).toBe("free");
    expect(quiz.questions[1]!.points).toBe(3.5);
    expect(quiz.questions[1]!.rubricMd).toContain("Subsumtion");

    expect(quiz.questions[2]!.type).toBe("card");
    expect(quiz.questions[2]!.solutionMd).toContain("Zwecke");
  });
});
