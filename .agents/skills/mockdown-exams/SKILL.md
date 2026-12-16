---
name: mockdown-exams
description: Create, revise, grade, and target mock exams for the Mockdown Exams Obsidian plugin (`exam: quiz`, `exam: review`, `format: 1`). Use when turning lecture notes, slides, or professor review sheets into Mockdown Exams quiz notes, fixing validation errors or improving existing quiz sets, grading submitted exam sessions into review notes, or building targeted follow-up drills from past mistakes.
---

# Mockdown Exams Skill

Author valid, exam-grade Markdown quiz sets, grade submitted sessions, and generate targeted follow-up drills for the **Mockdown Exams** Obsidian plugin (`md-study-engine`).

For the full file format contract and complete examples (`exam: quiz`, `exam: session`, `exam: review`), read [`references/format.md`](references/format.md). If the student's vault already contains `md-study-engine/FORMAT.md` or `md-study-engine/AGENTS.md`, respect any vault-specific layout or rules there too.

---

## Core Boundaries

- **Write ownership:**
  - **You write:** `<subject>/quizzes/<quiz_id>.md`, `<subject>/reviews/<session_id>.md`, and optional mistake-log / `error-types.md` notes when requested or already present.
  - **Plugin writes:** `<subject>/sessions/<session_id>.md` (read-only for agents — **never** edit files in `sessions/`).
- **Subject isolation:** Base questions strictly on the lecture notes, slides, or professor review sheets for the student's **current subject**. Never pull course facts from other subjects' quizzes, sessions, or shared `md-study-engine/` instruction files.
- **Stable IDs (critical for history & AnkiConnect):** Never rename or renumber existing `question_id` values when revising a quiz unless an ID is invalid or duplicated. Mockdown Exams tracks attempt history and updates pushed Anki cards in place via `mse-id:<question_id>` tags without writing Anki IDs into notes.
- **No direct Anki mutation by default:** Author clean quiz Markdown so the student can run mock exams in Obsidian and push sets or mistakes to Anki from the plugin. Do not push directly to AnkiConnect unless the student explicitly asks.

---

## Vault Layout

Default per-module layout (the plugin discovers `exam: quiz` notes anywhere in the vault):

```text
<subject-folder>/
├── lecture slides & notes ...
├── quizzes/<quiz_id>.md        # Quiz sets you create/edit
├── sessions/<session_id>.md    # Written only by the Obsidian plugin
└── reviews/<session_id>.md     # Reviews you write (exact same filename as session)
```

If the vault uses central mode, place files inside the configured study folder (`md-study-engine/quizzes/<subject>/`, `reviews/`).

---

## Workflow 1: Create a Quiz Set

1. **Inspect the subject folder first:**
   - Read the target lecture notes, slides, or professor review sheets.
   - Scan existing `<subject>/quizzes/*.md` files to avoid duplicate questions and ensure globally unique `quiz_id` and `question_id` values (`a-z0-9-`, e.g. `wr-v1-001`).
2. **Choose question types deliberately:**
   - **`card`** — Short active recall answered in the student's own words (default `1 pt`): definitions, legal norms/sections, core formulas, crisp distinctions. Also translates cleanest to Anki flashcards.
   - **`mc`** — Single-select or multi-select (`2–9` options, `>1` checked = multi-select): sharp distinctions, traps, prerequisites, true/false contrasts. Keep distractors plausible and parallel in length/specificity so wording never leaks the answer.
   - **`free`** — Structured explanations, case applications, derivations, multi-step reasoning (`points` required + `### Rubric` required for consistent grading).
3. **Apply question-writing quality rules:**
   - **One target per question:** Especially for `card`, test one concept, reason, or distinction. Split compound prompts that hide unrelated facts.
   - **Self-contained, no leaks:** Every question must stand alone without surrounding lecture text and must not telegraph the answer.
   - **Prefer understanding over rote wording:** Ask *why*, *how*, *when*, or *what differs* — not just "Define X" (unless exact statutory/exam wording is required, e.g. law definitions).
   - **Respect professor templates:** When the source is a professor's review sheet or sample exam, cover its questions faithfully, preserve exact statutory/textbook references in `- reference:`, and align point weights and rubrics to exam expectations.
   - **Minimal `### Solution`, extra context in `### Explanation`:** Keep `### Solution` to the smallest complete answer that earns full credit; put background, examples, or common traps in `### Explanation`.
   - **Fewer, stronger questions:** Be selective — do not turn every sentence of a slide deck into filler questions. If a source claim is ambiguous or missing, flag it instead of inventing facts.
4. **Verify format strictly before finishing:**
   - Required frontmatter: `exam: quiz`, `format: 1`, `quiz_id`, `title` (optional: `tags`, `time_min`, `source`).
   - Required per-question heading: `## <question_id>` (optional ` – Short Title`), with `- type: mc | free | card` immediately below.
   - Allowed `###` headings only (`Question`, `Options`, `Solution`, `Rubric`, `Explanation`) — typos fail plugin validation.
   - No `##` or `###` headings inside prose outside fenced code blocks (` ``` ` / `~~~`).
   - LaTeX: `$...$` (inline) and `$$...$$` (display) work natively in both Obsidian and Mockdown Exams' Anki push.

---

## Workflow 2: Revise or Fix an Existing Quiz Set

- **Preserve all valid `question_id`s** and frontmatter `quiz_id` so past sessions, mistake tracking, and AnkiConnect updates (`mse-id:<question_id>`) stay linked.
- When fixing validator errors, consult `references/format.md` and fix every reported line/section without dropping question content.
- When improving weak questions, tighten ambiguous prompts, fix leaking MC distractors, add missing `### Rubric` criteria on `free` questions, and move verbose commentary from `### Solution` into `### Explanation`.

---

## Workflow 3: Grade a Submitted Session

1. Read `<subject>/sessions/<session_id>.md` (must have `status: submitted`; never modify it).
2. Also check for prior reviews in `<subject>/reviews/` and any mistake-log / `error-types.md` note (check the subject folder first, then `md-study-engine/`) to spot recurring patterns.
3. Grade strictly to exam standards:
   - Grade every `type: free` and every answered `type: card` response against its `### Reference Solution` and `### Grading Rubric`. Deduct points when key justifications, conditions, mechanisms, or statutory/formula citations are missing.
   - `mc` answers are already auto-graded by the plugin (`- points:` is ignored for `mc`), but add concise `### Feedback` and `- error_types:` for missed or guessed MC questions when helpful.
4. Write `<subject>/reviews/<session_id>.md` (exact same filename as the session):
   - Frontmatter: `exam: review`, `format: 1`, `session_id`, `date` (`YYYY-MM-DD`), optional `reviewed_by`.
   - Include `## Overall` with `- points: <earned> / <max>` and a brief summary.
   - One `## <answer_id>` section per graded item (matching the exact `## <answer_id>` heading in the session file) with `- points:`, optional `- error_types:`, and `### Feedback`.
   - Include `## Recommendations` with 2–5 concrete next study steps and trailing topic tags in backticks (e.g. `` `kaufmann` `prokura` ``).
   - If you propose new error-type slugs, list them under `## Suggested Error Types` without editing `error-types.md` unasked.

---

## Workflow 4: Generate Targeted Follow-Up Practice

1. Read recent `reviews/`, `sessions/`, and any mistake-log note for the **current subject**.
2. Identify recurring `error_types`, weak tags, missed/partial/guessed questions, and open recommendations.
3. Create a focused drill set at `<subject>/quizzes/targeted-<YYYY-MM-DD>.md` (unique `quiz_id` and `question_id`s) targeting those gaps from fresh angles rather than copying old prompts verbatim.
