# MD Study Engine (Obsidian Plugin)

An **agent-first**, local-first Markdown mock exam engine natively inside Obsidian — zero Python, zero local server, zero mandatory API keys.

## Philosophy

- **Obsidian + MD Study Engine** handles what plain Markdown notes and LLMs cannot do: rendering quizzes distraction-free without spoilers, shuffling multiple-choice options, running a timer, autosaving answers directly to your vault, and producing deterministic Markdown session reports (`sessions/<id>.md`).
- **Your AI coding agent** (Claude Code, Cowork, Antigravity, Codex, Cursor, etc.) handles everything it excels at: generating mock exams from your lecture notes, grading open-ended free-text and own-words flashcard responses (`reviews/<id>.md`), and building targeted follow-up drills.

## V1 Features

- **Vault-wide quiz discovery:** Recognizes any note with `exam: quiz` (and legacy `lernapp: quiz`) frontmatter.
- **One-click launch:** Top action banner on quiz notes, Ribbon quiz picker, Command Palette (`Start mock exam from current note`, `Open quiz picker`, `Resume in-progress exam session`).
- **Distraction-free Exam View:**
  - Native Obsidian `MarkdownRenderer` support (LaTeX math, Mermaid diagrams, tables, code blocks, callouts, `[[Wikilinks]]`).
  - Strict spoiler protection while `status: in_progress` (solutions, rubrics, explanations, references, and MC answer keys are never rendered).
  - Multiple choice (single & multi-select, deterministic per-session shuffling, optional *Guessed / unsure* flag), Free-text, and own-words Flashcards.
  - Countdown/overtime timer, compact question navigator, optional per-question *Report question*, keyboard shortcuts (`Cmd/Ctrl+S`, `1–9` for MC options).
- **Vault-native autosave & post-submit summary:** Debounced writes directly via `app.vault.modify()`, exact-match MC auto-grading, visual option diff, revealed solutions/rubrics, and 1-click **Copy agent grading prompt**.
- **Strict validation & onboarding:** Pinpoints exact file/line/`question_id` errors with a 1-click **Copy fix prompt for agent**, plus a command to drop `FORMAT.md`, `AGENTS.md`, and starter `error-types.md` into your study folder (respecting legacy German `quizze/` / `sitzungen/` / `bewertungen/` layouts automatically).

## Development

```bash
npm install
npm test
npm run build
```

To dogfood directly in a local Obsidian vault, copy `main.js`, `manifest.json`, and `styles.css` into `<your-vault>/.obsidian/plugins/md-study-engine/` and enable **MD Study Engine** under *Settings → Community plugins*.
