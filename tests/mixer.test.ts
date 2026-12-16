import { describe, expect, it } from "vitest";
import {
  type Question,
  type Quiz,
  buildCustomExamQuiz,
  collectAvailableTags,
  filterQuestionsForCustomExam,
  parseQuiz,
  summarizeQuestionPool,
} from "../src/formats";
import {
  resolveCustomExamSessionsDir,
  resolveStudyLayout,
} from "../src/templates/agentFiles";

const QUIZ_A_MD = `---
exam: quiz
format: 1
quiz_id: algo-01
title: Algorithms Pool 1
tags: [algorithms, graphs]
---

## algo-01-001
- type: mc
- tags: basics

### Question
MC Question 1?

### Options
- [x] Yes
- [ ] No

## algo-01-002
- type: free
- points: 3
- tags: shortest-path

### Question
Free Question 1?

### Solution
Reference 1.
`;

const QUIZ_B_MD = `---
exam: quiz
format: 1
quiz_id: sec-01
title: Computer Security Pool 1
tags: [security, crypto]
---

## sec-01-001
- type: card
- tags: tls

### Question
What is PFS?

### Solution
Ephemeral keys.

## sec-01-002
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
    parseQuiz(QUIZ_A_MD, "Fall 2026/Algorithms/quizzes/algo-01.md"),
    parseQuiz(QUIZ_B_MD, "Fall 2026/Computer Security/quizzes/sec-01.md"),
  ];
}

describe("custom exam mixer", () => {
  it("filters by quizIds, question types, and tags", () => {
    const quizzes = loadFixtureQuizzes();

    const all = filterQuestionsForCustomExam(quizzes, {});
    expect(all).toHaveLength(4);

    const onlyMc = filterQuestionsForCustomExam(quizzes, { types: ["mc"] });
    expect(onlyMc.map((q) => q.questionId)).toEqual(["algo-01-001", "sec-01-002"]);

    const onlyTls = filterQuestionsForCustomExam(quizzes, { tags: ["tls"] });
    expect(onlyTls.map((q) => q.questionId)).toEqual(["sec-01-001", "sec-01-002"]);

    const onlyAlgoFree = filterQuestionsForCustomExam(quizzes, {
      quizIds: ["algo-01"],
      types: ["free"],
    });
    expect(onlyAlgoFree.map((q) => q.questionId)).toEqual(["algo-01-002"]);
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
      "algo-01-001",
      "algo-01-002",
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
      "algorithms",
      "basics",
      "crypto",
      "graphs",
      "security",
      "shortest-path",
      "tls",
    ]);
  });

  it("saves same-module custom exams inside the module folder and falls back to studyFolder when cross-module", () => {
    const studyPaths = resolveStudyLayout("Courses/md-study-engine", () => false);

    // Same module (multiple quizzes in Algorithms/quizzes/)
    const sameModuleDir = resolveCustomExamSessionsDir(
      [
        "Courses/Algorithms/quizzes/pool-1.md",
        "Courses/Algorithms/quizzes/pool-2.md",
      ],
      studyPaths,
      "module",
      () => false,
    );
    expect(sameModuleDir).toBe("Courses/Algorithms/sessions");

    // Cross-module (Algorithms + Computer Security) -> central fallback
    const crossModuleDir = resolveCustomExamSessionsDir(
      [
        "Courses/Algorithms/quizzes/pool-1.md",
        "Courses/Computer Security/quizzes/pool-1.md",
      ],
      studyPaths,
      "module",
      () => false,
    );
    expect(crossModuleDir).toBe("Courses/md-study-engine/sessions");

    // Central mode always uses central sessionsDir
    const centralDir = resolveCustomExamSessionsDir(
      ["Courses/Algorithms/quizzes/pool-1.md"],
      studyPaths,
      "central",
      () => false,
    );
    expect(centralDir).toBe("Courses/md-study-engine/sessions");
  });

  it("draws by target points, balances evenly across combined subjects, and sets 1 pt = 1 min auto time", () => {
    const quizzes = loadFixtureQuizzes();
    // QUIZ_A has 1 MC (1 pt) + 1 Free (3 pts) = 4 pts
    // QUIZ_B has 1 Card (1 pt) + 1 MC (1 pt) = 2 pts
    const stats = summarizeQuestionPool(filterQuestionsForCustomExam(quizzes, {}));
    expect(stats).toEqual({
      totalQuestions: 4,
      totalPoints: 6,
      mcCount: 2,
      freeCount: 1,
      cardCount: 1,
    });

    const balanced = buildCustomExamQuiz(
      quizzes,
      {
        count: 10,
        targetMode: "points",
        targetPoints: 4,
        balanceByFolder: true,
        autoTimeFromPoints: true,
        timeMin: null,
        shuffleQuestions: false,
      },
      () => 0.5,
    );

    expect(balanced).not.toBeNull();
    const drawnPts = balanced!.questions.reduce((s, q) => s + q.points, 0);
    // 2 pts budget per folder -> 1 pt from Algorithms (mc, since 3pt free > 2pt) + 2 pts from Computer Security = 3 pts (or topped up to 4 pts if remaining fits)
    expect(drawnPts).toBeLessThanOrEqual(4);
    expect(drawnPts).toBeGreaterThanOrEqual(2);
    // Both subjects represented
    const quizIds = new Set(balanced!.questions.map((q) => q.quizId));
    expect(quizIds.size).toBe(2);
    // 1 pt = 1 min auto time limit
    expect(balanced!.timeMin).toBe(Math.ceil(drawnPts));
  });
});

describe("onlyAnkiStruggling", () => {
  const mk = (id: string): Question =>
    ({ questionId: id, quizId: "q", type: "mc", tags: [], points: 1 }) as unknown as Question;
  const quiz = { quizId: "q", questions: [mk("a"), mk("b"), mk("c")] } as unknown as Quiz;
  const ids = (qs: Question[]) => qs.map((x) => x.questionId);

  it("is unchanged when not set", () => {
    expect(ids(filterQuestionsForCustomExam([quiz], {}))).toEqual(["a", "b", "c"]);
    expect(
      ids(filterQuestionsForCustomExam([quiz], { ankiStrugglingIds: new Set(["a"]) })),
    ).toEqual(["a", "b", "c"]);
  });

  it("restricts to struggling ids, and to nothing without ids", () => {
    const on = { onlyAnkiStruggling: true };
    expect(
      ids(filterQuestionsForCustomExam([quiz], { ...on, ankiStrugglingIds: new Set(["b"]) })),
    ).toEqual(["b"]);
    expect(ids(filterQuestionsForCustomExam([quiz], on))).toEqual([]);
  });

  it("unions with other focus ids", () => {
    expect(
      ids(
        filterQuestionsForCustomExam([quiz], {
          onlyQuestionIds: new Set(["a"]),
          onlyAnkiStruggling: true,
          ankiStrugglingIds: new Set(["c"]),
        }),
      ),
    ).toEqual(["a", "c"]);
  });
});

describe("weighted balancing (course parts)", () => {
  function partQuiz(quizId: string, n: number, points = 1): Quiz {
    return {
      quizId,
      title: quizId,
      tags: [],
      timeMin: null,
      source: null,
      formatVersion: 1,
      path: `M/quizzes/${quizId}.md`,
      questions: Array.from({ length: n }, (_, i) => ({
        questionId: `${quizId}-${i}`,
        quizId,
        type: "free",
        questionMd: "Q",
        title: null,
        tags: [],
        points,
        reference: null,
        options: [],
        solutionMd: "A",
        rubricMd: null,
        explanationMd: null,
        shuffle: false,
        line: null,
      })),
    };
  }
  const quizzes = [partQuiz("hgr", 30), partQuiz("air", 30), partQuiz("misc", 30)];
  const folderByQuizId = new Map([
    ["hgr", "Handelsrecht"],
    ["air", "Arbeitsrecht"],
    ["misc", "\u0000unassigned"],
  ]);
  const byPart = (quiz: Quiz | null) => {
    const counts = new Map<string, number>();
    for (const q of quiz?.questions ?? []) counts.set(q.quizId, (counts.get(q.quizId) ?? 0) + q.points);
    return Object.fromEntries(counts);
  };

  it("splits target points by weight and leaves unweighted groups out", () => {
    const quiz = buildCustomExamQuiz(quizzes, {
      targetMode: "points",
      targetPoints: 40,
      count: 0,
      balanceByFolder: true,
      folderByQuizId,
      folderWeights: new Map([["Handelsrecht", 3], ["Arbeitsrecht", 1]]),
      timeMin: 40,
    });
    expect(byPart(quiz)).toEqual({ hgr: 30, air: 10 });
    expect(quiz?.timeMin).toBe(40);
  });

  it("tops up from unweighted groups when a part runs short", () => {
    const quiz = buildCustomExamQuiz([partQuiz("hgr", 5), partQuiz("air", 30), partQuiz("misc", 30)], {
      targetMode: "points",
      targetPoints: 20,
      count: 0,
      balanceByFolder: true,
      folderByQuizId,
      folderWeights: new Map([["Handelsrecht", 1], ["Arbeitsrecht", 1]]),
      timeMin: 20,
    });
    const parts = byPart(quiz);
    expect(parts["hgr"]).toBe(5);
    expect(parts["air"]).toBeGreaterThanOrEqual(10);
    expect((parts["air"] ?? 0) + (parts["misc"] ?? 0) + 5).toBe(20);
  });

  it("splits question counts by weight", () => {
    const quiz = buildCustomExamQuiz(quizzes, {
      targetMode: "count",
      count: 10,
      balanceByFolder: true,
      folderByQuizId,
      folderWeights: new Map([["Handelsrecht", 60], ["Arbeitsrecht", 40]]),
      timeMin: null,
    });
    expect(byPart(quiz)).toEqual({ hgr: 6, air: 4 });
  });
});
