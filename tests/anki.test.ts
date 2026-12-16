import { beforeEach, describe, expect, it } from "vitest";
import type { Question, Quiz, Session } from "../src/formats";
import { collectMistakeAnkiItems, weakQuestionIdsOfSession } from "../src/anki/ankiMistakes";
import {
  buildAnkiCard,
  buildAnkiDeckName,
  markdownToAnkiHtml,
} from "../src/anki/ankiFormat";
import {
  AnkiConnectClient,
  ANKI_MISTAKE_TAG,
  AnkiConnectError,
  formatAnkiPushSummary,
  pushToAnki,
  testAnkiConnection,
} from "../src/anki/ankiConnect";
import { setRequestUrlHandler } from "./mocks/obsidian";

function q(partial: Partial<Question>): Question {
  return {
    questionId: "Q1",
    quizId: "quiz-1",
    type: "card",
    questionMd: "What?",
    title: null,
    tags: [],
    points: 0,
    reference: null,
    options: [],
    solutionMd: null,
    rubricMd: null,
    explanationMd: null,
    shuffle: false,
    line: null,
    ...partial,
  };
}

const quiz: Pick<Quiz, "quizId" | "title" | "tags"> = {
  quizId: "quiz-1",
  title: "Sorting",
  tags: ["algo rithms"],
};

describe("markdown conversion", () => {
  it("handles inline formatting, escaping, math and wikilinks", () => {
    const html = markdownToAnkiHtml("**b** *i* `a<b` $x^2$ $$y$$ [[Note|Alias]] [[Other]] <script>");
    expect(html).toContain("<b>b</b>");
    expect(html).toContain("<i>i</i>");
    expect(html).toContain("<code>a&lt;b</code>");
    expect(html).toContain("\\(x^2\\)");
    expect(html).toContain("\\[y\\]");
    expect(html).toContain("Alias");
    expect(html).toContain("Other");
    expect(html).not.toContain("[[");
    expect(html).toContain("&lt;script&gt;");
  });

  it("does not convert dollars inside code", () => {
    const html = markdownToAnkiHtml("`$a$`\n\n```\n$$b$$\n```");
    expect(html).toContain("<code>$a$</code>");
    expect(html).toContain("<pre><code>$$b$$</code></pre>");
  });

  it("renders paragraphs, line breaks, lists and tables", () => {
    const html = markdownToAnkiHtml("one\ntwo\n\n- a\n- b\n\n1. x\n2. y\n\n| H1 | H2 |\n|---|---|\n| 1 | 2 |");
    expect(html).toContain("<p>one<br>two</p>");
    expect(html).toContain("<ul><li>a</li><li>b</li></ul>");
    expect(html).toContain("<ol><li>x</li><li>y</li></ol>");
    expect(html).toContain("<th>H1</th>");
    expect(html).toContain("<td>2</td>");
  });
});

describe("buildAnkiCard", () => {
  it("builds a card question", () => {
    const card = buildAnkiCard(
      quiz,
      q({
        title: "Intro",
        solutionMd: "Answer $a$",
        explanationMd: "Because",
        reference: "Book p. 3",
      }),
    );
    expect(card.frontHtml).toContain("Q1");
    expect(card.frontHtml).toContain("Intro");
    expect(card.frontHtml).toContain("What?");
    expect(card.backHtml).toContain("Answer \\(a\\)");
    expect(card.backHtml).toContain("Because");
    expect(card.backHtml).toContain("Book p. 3");
    expect(card.tags).toEqual(
      expect.arrayContaining(["md-study-engine", "mse-id:Q1", "quiz-1", "algo_rithms"]),
    );
  });

  it("builds a free question with points label", () => {
    const card = buildAnkiCard(quiz, q({ type: "free", points: 3, solutionMd: "Sol" }));
    expect(card.frontHtml).toContain("3 pts");
    expect(card.backHtml).toContain("Sol");
  });

  it("builds single and multi select mc questions", () => {
    const single = buildAnkiCard(
      quiz,
      q({
        type: "mc",
        options: [
          { text: "One", correct: false },
          { text: "Two", correct: true },
        ],
      }),
    );
    expect(single.frontHtml).toContain("A)");
    expect(single.frontHtml).toContain("B)");
    expect(single.backHtml).toContain("✓");
    expect(single.backHtml).toContain("Two");
    expect(single.backHtml).not.toContain("One");

    const multi = buildAnkiCard(
      quiz,
      q({
        type: "mc",
        options: [
          { text: "One", correct: true },
          { text: "Two", correct: false },
          { text: "Three", correct: true },
        ],
      }),
    );
    expect(multi.backHtml.match(/✓/g)).toHaveLength(2);
    expect(multi.backHtml).toContain("Three");
  });
});

describe("buildAnkiDeckName", () => {
  it("joins non-empty parts", () => {
    expect(buildAnkiDeckName("Root", "Math", "Set 1")).toBe("Root::Math::Set 1");
    expect(buildAnkiDeckName("", "Math", "Set::1")).toBe("Math::Set:1");
    expect(buildAnkiDeckName("", undefined, "Set")).toBe("Mockdown Exams::Set");
  });
});

interface Call {
  action: string;
  params: Record<string, unknown>;
}

type Handler = (params: Record<string, unknown>) => unknown;

function installAnki(handlers: Record<string, Handler>): Call[] {
  const calls: Call[] = [];
  setRequestUrlHandler((req) => {
    const body = JSON.parse(req.body ?? "{}") as { action: string; params?: Record<string, unknown> };
    const params = body.params ?? {};
    calls.push({ action: body.action, params });
    let json: unknown;
    try {
      json = { result: handlers[body.action]?.(params) ?? null, error: null };
    } catch (e) {
      json = { result: null, error: (e as Error).message };
    }
    return Promise.resolve({ status: 200, text: "", json });
  });
  return calls;
}

const url = "http://127.0.0.1:8765";
const sorting = { quizId: "quiz-1", title: "Sorting", tags: [], path: "Math/sorting.md" };
const item = (id: string, quizPart = sorting) => ({
  quiz: quizPart,
  question: q({ questionId: id, solutionMd: "S" }),
});
const opts = { rootDeck: "", autoSync: false };
const base: Record<string, Handler> = { modelNames: () => ["Mockdown Exams"], modelFieldNames: () => ["Front", "Back"] };

describe("AnkiConnect client", () => {
  beforeEach(() => {
    setRequestUrlHandler(() => Promise.reject(new Error("ECONNREFUSED")));
  });

  it("reports the API version", async () => {
    installAnki({ version: () => 6 });
    expect(await testAnkiConnection(url)).toBe(6);
  });

  it("explains an unreachable Anki", async () => {
    const err = await testAnkiConnection(url).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(AnkiConnectError);
    expect((err as AnkiConnectError).unreachable).toBe(true);
  });

  it("creates the model and deck, adds new notes, and syncs", async () => {
    const calls = installAnki({ modelNames: () => ["Basic"], findNotes: () => [] });
    const result = await pushToAnki(new AnkiConnectClient(url), [item("Q1")], {
      rootDeck: "",
      autoSync: true,
    });
    const actions = calls.map((c) => c.action);
    expect(actions).toContain("createModel");
    expect(actions).toContain("createDeck");
    expect(calls.find((c) => c.action === "addNote")!.params["note"]).toMatchObject({
      modelName: "Mockdown Exams",
      options: { allowDuplicate: false, duplicateScope: "deck" },
    });
    expect(result).toMatchObject({ added: 1, updated: 0, synced: true, syncError: null });
    expect(result.decks).toHaveLength(1);
  });

  it("skips model creation when present and does not sync when disabled", async () => {
    const calls = installAnki({ ...base, findNotes: () => [] });
    await pushToAnki(new AnkiConnectClient(url), [item("Q1")], opts);
    const actions = calls.map((c) => c.action);
    expect(actions).not.toContain("createModel");
    expect(actions).not.toContain("sync");
  });

  it("updates an existing note found by mse-id and moves it to the new deck", async () => {
    const calls = installAnki({
      ...base,
      findNotes: (p) => {
        expect(p["query"]).toContain("mse-id:Q1");
        return [42];
      },
      notesInfo: () => [
        { noteId: 42, modelName: "Mockdown Exams", tags: ["mse-id:Q1"], fields: { Front: { value: "old" }, Back: { value: "old" } }, cards: [7] },
      ],
      cardsInfo: () => [{ cardId: 7, deckName: "Old" }],
    });
    const result = await pushToAnki(new AnkiConnectClient(url), [item("Q1")], opts);
    const actions = calls.map((c) => c.action);
    expect(actions).toContain("updateNoteFields");
    expect(actions).toContain("addTags");
    expect(actions).not.toContain("addNote");
    const move = calls.find((c) => c.action === "changeDeck")!;
    expect(move.params["cards"]).toEqual([7]);
    expect(move.params["deck"]).toBe(result.decks[0]);
    expect(result).toMatchObject({ added: 0, updated: 1, moved: 1 });
  });

  it("leaves an identical note in the right deck untouched", async () => {
    const card = buildAnkiCard(sorting, q({ questionId: "Q1", solutionMd: "S" }));
    const calls = installAnki({
      ...base,
      findNotes: () => [42],
      notesInfo: () => [
        { noteId: 42, modelName: "Mockdown Exams", tags: [...card.tags], fields: { Front: { value: card.frontHtml }, Back: { value: card.backHtml } }, cards: [7] },
      ],
      cardsInfo: () => [{ cardId: 7, deckName: buildAnkiDeckName("", "Math", "Sorting") }],
    });
    const result = await pushToAnki(new AnkiConnectClient(url), [item("Q1")], opts);
    expect(calls.map((c) => c.action)).not.toContain("changeDeck");
    expect(calls.map((c) => c.action)).not.toContain("updateNoteFields");
    expect(result.unchanged).toBe(1);
  });

  it("keeps each question's source deck in a mixed push", async () => {
    const calls = installAnki({ ...base, findNotes: () => [] });
    const other = { quizId: "quiz-2", title: "Graphs", tags: [], path: "CS/graphs.md" };
    const result = await pushToAnki(new AnkiConnectClient(url), [item("Q1"), item("Q2", other)], opts);
    expect(calls.filter((c) => c.action === "createDeck")).toHaveLength(2);
    expect(result.decks).toHaveLength(2);
    expect(result.added).toBe(2);
  });

  it("makes pushed mistakes due today and tags them, even when the notes were unchanged", async () => {
    const card = buildAnkiCard(sorting, q({ questionId: "Q1", solutionMd: "S" }));
    const calls = installAnki({
      ...base,
      findNotes: () => [42],
      notesInfo: () => [
        { noteId: 42, modelName: "Mockdown Exams", tags: [...card.tags], fields: { Front: { value: card.frontHtml }, Back: { value: card.backHtml } }, cards: [7] },
      ],
      cardsInfo: () => [{ cardId: 7, deckName: buildAnkiDeckName("", "Math", "Sorting") }],
      addNote: () => 99,
      findCards: (p) => {
        expect(p["query"]).toBe("nid:99,42");
        return [7, 100];
      },
    });
    const result = await pushToAnki(new AnkiConnectClient(url), [item("Q2"), item("Q1")], {
      ...opts,
      markDueToday: true,
    });
    expect(result).toMatchObject({ added: 1, unchanged: 1, dueToday: 2, dueError: null });
    expect(calls.find((c) => c.action === "addTags")!.params).toEqual({ notes: [99, 42], tags: ANKI_MISTAKE_TAG });
    expect(calls.find((c) => c.action === "setDueDate")!.params).toEqual({ cards: [7, 100], days: "0" });
    expect(formatAnkiPushSummary("your mistakes", result)).toContain("2 cards are due today");
  });

  it("does not reschedule anything on a normal set push", async () => {
    const calls = installAnki({ ...base, findNotes: () => [], addNote: () => 99 });
    const result = await pushToAnki(new AnkiConnectClient(url), [item("Q1")], opts);
    expect(calls.map((c) => c.action)).not.toContain("setDueDate");
    expect(result.dueToday).toBe(0);
  });

  it("reports an AnkiConnect without setDueDate instead of failing the push", async () => {
    installAnki({
      ...base,
      findNotes: () => [],
      addNote: () => 99,
      findCards: () => [100],
      setDueDate: () => {
        throw new Error("unsupported action");
      },
    });
    const result = await pushToAnki(new AnkiConnectClient(url), [item("Q1")], { ...opts, markDueToday: true });
    expect(result.added).toBe(1);
    expect(result.dueToday).toBe(0);
    expect(result.dueError).toContain("unsupported action");
    expect(formatAnkiPushSummary("your mistakes", result)).toContain("Could not make the cards due today");
  });

  it("survives a failing sync", async () => {
    installAnki({
      ...base,
      findNotes: () => [],
      sync: () => {
        throw new Error("AnkiWeb login required");
      },
    });
    const result = await pushToAnki(new AnkiConnectClient(url), [item("Q1")], { rootDeck: "", autoSync: true });
    expect(result.added).toBe(1);
    expect(result.synced).toBe(false);
    expect(result.syncError).toContain("AnkiWeb login required");
  });
});

describe("collectMistakeAnkiItems", () => {
  const mk = (id: string, quizId: string) => q({ questionId: id, quizId, type: "mc" });
  const quizA = { quizId: "a", title: "A", tags: [], path: "Math/a.md", questions: [mk("A1", "a"), mk("A2", "a")] };
  const quizB = { quizId: "b", title: "B", tags: [], path: "CS/b.md", questions: [mk("B1", "b")] };
  const answer = (questionId: string, result: "correct" | "incorrect", guessed = false) =>
    ({ answerId: `ans-${questionId}`, questionId, type: "mc", result, guessed, maxPoints: 1 }) as unknown as Session["answers"][number];

  it("keeps only weak answers and maps each to its source quiz", () => {
    const session = {
      answers: [answer("A1", "incorrect"), answer("A2", "correct"), answer("B1", "correct", true)],
    } as unknown as Session;
    const byId = new Map([...quizA.questions, ...quizB.questions].map((x) => [x.questionId, x]));
    const items = collectMistakeAnkiItems(session, null, byId, [quizA, quizB]);
    expect(items.map((i) => [i.question.questionId, i.quiz.quizId])).toEqual([
      ["A1", "a"],
      ["B1", "b"],
    ]);
    expect(weakQuestionIdsOfSession(session, null)).toEqual(["A1", "B1"]);
  });
});
