# MD Study Engine (Obsidian Plugin)

An **agent-first**, local-first Markdown mock exam engine natively inside Obsidian — zero Python, zero local server, zero mandatory API keys.

## How It Works (3-Step Loop)

1. **Your AI Agent creates mock exams inside each subject folder (`<subject>/quizzes/*.md`):** Point Claude Code, Cowork, Antigravity, Codex, or Cursor to the neutral shared `md-study-engine/AGENTS.md` and `FORMAT.md` so each subject-specific AI project stays 100% isolated from other courses.
2. **Take exams distraction-free in Obsidian (`<subject>/sessions/*.md`):** Quiz notes are discovered vault-wide and open behind a **spoiler-free cover** so answer keys and solutions are never accidentally revealed. Launch into `ExamView` with MC shuffling, multi-select, free-text, own-words flashcards, timer, keyboard shortcuts, and vault autosave.
3. **Your AI Agent grades & coaches (`<subject>/reviews/*.md`):** Submitting auto-grades MC with a clear visual diff and gives you a **1-click grading prompt** pointing your agent to your session file and `FORMAT.md` (your agent decides whether to track recurring mistakes per subject or centrally).

## Features

- **Interactive Study Hub & Landing Page:** Opens once on first install (and anytime via the graduation-cap ribbon icon). Explains the workflow, auto-detects existing study folders (including legacy German `quizze/` / `sitzungen/` / `bewertungen/` layouts), initializes `FORMAT.md`, `AGENTS.md`, and an optional starter demo quiz, and provides 1-click AI agent prompts.
- **Spoiler-Free Note Cover:** Clicking any `exam: quiz` (or `in_progress` session) note displays a clean start/resume screen instead of exposing `[x]` markers or `### Solution`. One click reveals raw Markdown whenever you want to edit.
- **Distraction-Free `ExamView`:** Native Obsidian `MarkdownRenderer` (LaTeX, Mermaid, tables, code blocks, callouts, `[[Wikilinks]]`), strict spoiler protection while `in_progress`, countdown/overtime timer, question navigator, `Cmd/Ctrl+S` + `1–9` shortcuts, and serialized Vault autosave.
- **Strict Validation + Fix Prompts:** Pinpoints exact file/line/`question_id` errors with a 1-click **Copy fix prompt for agent**.

## Installation (via BRAT)

1. Install **BRAT** (by TfTHacker) from *Settings → Community plugins → Browse*.
2. Open BRAT settings → **Add beta plugin** → enter `kenanwienberg/obsidian-md-study-engine`.
3. Enable **MD Study Engine** under *Settings → Community plugins* — the **Study Hub** landing page opens automatically to guide you through setup.

## Development

```bash
npm install
npm test
npm run build
```
