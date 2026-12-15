import { describe, expect, it } from "vitest";
import {
  type Quiz,
  buildCustomExamQuiz,
  collectAvailableTags,
  filterQuestionsForCustomExam,
  parseQuiz,
} from "../src/formats";
import {
  resolveCustomExamSessionsDir,
  resolveStudyLayout,
} from "../src/templates/agentFiles";

const QUIZ_A_MD = `---
exam: quiz
format: 1
quiz_id: it-recht-01
title: IT-Recht Pool 1
tags: [it-recht, dsgvo]
---

## it-recht-01-001
- type: mc
- tags: grundlagen

### Question
MC Question 1?

### Options
- [x] Yes
- [ ] No

## it-recht-01-002
- type: free
- points: 3
- tags: erlaubnis

### Question
Free Question 1?

### Solution
Reference 1.
`;

const QUIZ_B_MD = `---
exam: quiz
format: 1
quiz_id: it-sec-01
title: IT-Sicherheit Pool 1
tags: [it-sicherheit, krypto]
---

## it-sec-01-001
- type: card
- tags: tls

### Question
What is PFS?

### Solution
Ephemeral keys.

## it-sec-01-002
- type: mc
- tags: tls

### Question
MC Question 2?

### Options
- [ ] Wrong
- [x] Right
`;

function loadFixtureQuizzes(): Quiz[] {
  return [
    parseQuiz(QUIZ_A_MD, "3. Semester/IT-Recht/quizzes/it-recht-01.md"),
    parseQuiz(QUIZ_B_MD, "3. Semester/IT Sicherheit/quizzes/it-sec-01.md"),
  ];
}

describe("custom exam mixer", () => {
  it("filters by quizIds, question types, and tags", () => {
    const quizzes = loadFixtureQuizzes();

    const all = filterQuestionsForCustomExam(quizzes, {});
    expect(all).toHaveLength(4);

    const onlyMc = filterQuestionsForCustomExam(quizzes, { types: ["mc"] });
    expect(onlyMc.map((q) => q.questionId)).toEqual(["it-recht-01-001", "it-sec-01-002"]);

    const onlyTls = filterQuestionsForCustomExam(quizzes, { tags: ["tls"] });
    expect(onlyTls.map((q) => q.questionId)).toEqual(["it-sec-01-001", "it-sec-01-002"]);

    const onlyItRechtFree = filterQuestionsForCustomExam(quizzes, {
      quizIds: ["it-recht-01"],
      types: ["free"],
    });
    expect(onlyItRechtFree.map((q) => q.questionId)).toEqual(["it-recht-01-002"]);
  });

  it("samples up to count deterministically and builds a valid synthetic custom quiz", () => {
    const quizzes = loadFixtureQuizzes();
    const custom = buildCustomExamQuiz(
      quizzes,
      {
        count: 2,
        timeMin: 15,
        shuffleQuestions: false,
      },
      () => 0.5,
    );

    expect(custom).not.toBeNull();
    expect(custom!.quizId).toBe("custom");
    expect(custom!.title).toBe("Custom Exam – 2 questions");
    expect(custom!.timeMin).toBe(15);
    expect(custom!.questions).toHaveLength(2);
    expect(custom!.questions.map((q) => q.questionId)).toEqual([
      "it-recht-01-001",
      "it-recht-01-002",
    ]);

    const empty = buildCustomExamQuiz(quizzes, {
      count: 5,
      timeMin: null,
      tags: ["nonexistent-tag"],
    });
    expect(empty).toBeNull();
  });

  it("collects unique sorted tags across quizzes", () => {
    const quizzes = loadFixtureQuizzes();
    expect(collectAvailableTags(quizzes)).toEqual([
      "dsgvo",
      "erlaubnis",
      "grundlagen",
      "it-recht",
      "it-sicherheit",
      "krypto",
      "tls",
    ]);
  });

  it("saves same-module custom exams inside the module folder and falls back to studyFolder when cross-module", () => {
    const studyPaths = resolveStudyLayout("01 - Studium/md-study-engine", () => false);

    // Same module (multiple quizzes in IT-Recht/quizzes/)
    const sameModuleDir = resolveCustomExamSessionsDir(
      [
        "01 - Studium/3. Semester/IT-Recht/quizzes/pool-1.md",
        "01 - Studium/3. Semester/IT-Recht/quizzes/pool-2.md",
      ],
      studyPaths,
      "module",
      () => false,
    );
    expect(sameModuleDir).toBe("01 - Studium/3. Semester/IT-Recht/sessions");

    // Cross-module (IT-Recht + IT Sicherheit) -> central fallback
    const crossModuleDir = resolveCustomExamSessionsDir(
      [
        "01 - Studium/3. Semester/IT-Recht/quizzes/pool-1.md",
        "01 - Studium/3. Semester/IT Sicherheit/quizzes/pool-1.md",
      ],
      studyPaths,
      "module",
      () => false,
    );
    expect(crossModuleDir).toBe("01 - Studium/md-study-engine/sessions");

    // Central mode always uses central sessionsDir
    const centralDir = resolveCustomExamSessionsDir(
      ["01 - Studium/3. Semester/IT-Recht/quizzes/pool-1.md"],
      studyPaths,
      "central",
      () => false,
    );
    expect(centralDir).toBe("01 - Studium/md-study-engine/sessions");
  });
});
