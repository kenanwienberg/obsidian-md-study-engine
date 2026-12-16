---
name: mockdown-exams
description: Create, revise, grade, and target mock exams for the Mockdown Exams Obsidian plugin (`exam: quiz`, `exam: review`, `format: 1`). Use when turning lecture notes, slides, or professor review sheets into Mockdown Exams quiz notes, fixing validation errors or improving existing quiz sets, grading submitted exam sessions into review notes, or building targeted follow-up drills from past mistakes.
---

# Mockdown Exams Skill

Work with **Mockdown Exams** (`md-study-engine`) Markdown files in an Obsidian vault: author and revise `exam: quiz` sets, grade submitted `exam: session` notes into `exam: review` files, and create targeted follow-up drills.

Read [`references/format.md`](references/format.md) for the exact `format: 1` schema and examples. If the vault already has `md-study-engine/FORMAT.md` or `md-study-engine/AGENTS.md`, follow any vault-specific conventions there too.

---

## Hard Invariants

- **Write ownership:**
  - **Agent writes:** `<subject>/quizzes/<quiz_id>.md`, `<subject>/reviews/<session_id>.md`, and optional mistake-log / `error-types.md` notes.
  - **Plugin writes:** `<subject>/sessions/<session_id>.md` — treat `sessions/` as **read-only**, never edit them.
- **Subject isolation & faithfulness:** Ground every question strictly in the student's materials for the **current subject**. Never pull course facts from other subjects or from shared `md-study-engine/` instruction files. If source material is ambiguous or incomplete, flag it rather than inventing facts.
- **Stable IDs:** Never rename or renumber existing valid `question_id` values when editing a quiz. Both session history and the plugin's AnkiConnect push (`mse-id:<question_id>` tags) depend on stable IDs to update cards in place.
- **No unrequested Anki writes:** Write clean quiz Markdown; let the student push sets or mistakes from the plugin unless they explicitly ask you to touch Anki directly.

---

## Vault Layout

Default per-module layout (the plugin discovers `exam: quiz` notes anywhere in the vault):

```text
<subject-folder>/
├── lecture slides & notes ...
├── quizzes/<quiz_id>.md        # Quiz sets (agent)
├── sessions/<session_id>.md    # Exam runs (plugin only, read-only)
└── reviews/<session_id>.md     # Graded reviews (agent; same filename as session)
```

In central mode, files live under `md-study-engine/` (`quizzes/<subject>/`, `sessions/`, `reviews/`).

---

## Workflows

### 1. Create a Quiz Set
1. Read the target course materials and scan existing `<subject>/quizzes/*.md` files to avoid duplicating already-covered questions and to pick globally unique `quiz_id` and `question_id` values (`a-z0-9-`, e.g. `wr-v1-001`).
   If `<subject>/anki-stats.md` exists, read it too: it lists the questions and topics the student struggled with in Anki.
2. Use your judgment on scope, difficulty, and mix of `mc` (single or multi-select), `free` (requires `points` and benefits from `### Rubric`), and `card` (short own-words recall; translates cleanest to Anki). When working from a professor's review sheet or sample exam, stay faithful to its coverage and references (`- reference:`).
3. Keep `### Solution` concise (what earns full credit) and put optional extra context in `### Explanation`.
4. Verify strict schema compliance against [`references/format.md`](references/format.md):
   - Required frontmatter: `exam: quiz`, `format: 1`, `quiz_id`, `title`.
   - Only allowed `###` subsections (`Question`, `Options`, `Solution`, `Rubric`, `Explanation`) — unknown headings fail validation.
   - No `##` or `###` headings inside question/solution prose outside fenced code blocks.
   - Use standard `$...$` / `$$...$$` for LaTeX (works in both Obsidian and Anki push).

### 2. Revise or Fix an Existing Quiz Set
- Preserve all valid `quiz_id` and `question_id` values.
- Fix reported validation errors strictly against [`references/format.md`](references/format.md) without dropping question content.

### 3. Grade a Submitted Session
1. Read `<subject>/sessions/<session_id>.md` (`status: submitted`) plus any prior reviews or mistake-log / `error-types.md` note (check the subject folder first, then `md-study-engine/`).
2. Grade every `free` and answered `card` response strictly to exam standards against its `### Reference Solution` and `### Grading Rubric`. (`mc` is already auto-graded by the plugin, though brief feedback and `error_types` on missed/guessed MC items are welcome.)
3. Write `<subject>/reviews/<session_id>.md` (exact same filename as the session):
   - Required frontmatter: `exam: review`, `format: 1`, `session_id`, `date` (`YYYY-MM-DD`).
   - Exact matching `## <answer_id>` headings, with `- points:` (`0` to `max_points`) and `### Feedback`.
   - Include `## Recommendations` with concrete next steps and trailing backtick tags (e.g. `` `kaufmann` `prokura` ``).
   - Reuse existing slugs from `error-types.md` under `- error_types:` when present; list new suggestions under `## Suggested Error Types` without editing `error-types.md` unasked.

### 4. Generate Targeted Follow-Up Practice
1. Read recent `reviews/`, `sessions/`, and any mistake-log note for the **current subject**. If `<subject>/anki-stats.md` exists, read it too: it lists the questions and topics the student struggled with in Anki.
2. Create a focused drill set at `<subject>/quizzes/targeted-<YYYY-MM-DD>.md` (unique `quiz_id` and `question_id`s) addressing recurring weaknesses, missed/guessed items, and open recommendations.
