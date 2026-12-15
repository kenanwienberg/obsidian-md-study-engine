# Mockdown Exams

*Formerly MD Study Engine. Plugin ID and the `md-study-engine` folder in your vault stay the same.*

Turn your lecture notes into mock exams. Get graded by your agent. Repeat what you missed.

![Study Hub: subjects, sets and how much you have practiced](docs/screenshots/01-hub.png)

<details>
<summary>More screenshots</summary>

![Exam mixer: draw a mixed exam across subjects and sets](docs/screenshots/02-mixer.png)
![Exam view with a diagram question](docs/screenshots/03-exam-diagram.png)
![Exam view with a code question](docs/screenshots/04-exam-code.png)
![Results overview after submitting](docs/screenshots/05-results-overview.png)
![Feedback from your AI agent per question](docs/screenshots/06-ai-feedback.png)

</details>

## How It Works (3-Step Loop)

1. **Your AI agent creates mock exams inside each subject folder (`<subject>/quizzes/*.md`):** Point Claude Code, Cowork, Antigravity, Codex, or Cursor to the neutral shared `md-study-engine/AGENTS.md` and `FORMAT.md` so each subject-specific AI project stays 100% isolated from other courses.
2. **Take exams distraction-free in Obsidian (`<subject>/sessions/*.md`):** Quiz notes are discovered vault-wide and open behind a **spoiler-free cover** so answer keys and solutions are never accidentally revealed. Launch into the exam view with MC shuffling, multi-select, free-text, own-words flashcards, timer, keyboard shortcuts, and vault autosave.
3. **Your AI agent grades & coaches (`<subject>/reviews/*.md`):** Submitting auto-grades MC with a clear visual diff and gives you a **1-click grading prompt** pointing your agent to your session file and `FORMAT.md` (your agent decides whether to track recurring mistakes per subject or centrally).

## Features

- **Interactive Study Hub & onboarding:** Opens once on first install (and anytime via the graduation-cap ribbon icon or command palette). Explains the workflow, auto-detects existing study folders, initializes `FORMAT.md`, `AGENTS.md`, and an optional starter demo quiz, and provides 1-click AI agent prompts.
- **Spoiler-free note cover:** Clicking any `exam: quiz` (or `in_progress` session) note displays a clean start/resume screen instead of exposing `[x]` markers or `### Solution`. One click reveals raw Markdown whenever you want to edit.
- **Distraction-free exam view:** Native Obsidian `MarkdownRenderer` (LaTeX, Mermaid, tables, code blocks, callouts, `[[Wikilinks]]`), strict spoiler protection while `in_progress`, countdown/overtime timer, question navigator, `Cmd/Ctrl+S` + `1–9` shortcuts, and serialized Vault autosave.
- **Custom exam mixer:** Randomly draw mixed exams across folders, quizzes, tags, and question types (`mc`/`free`/`card`) in memory — no throwaway quiz files created, and same-module mixes save straight into that module's `sessions/` folder.
- **Repeat mistakes:** One toggle in the exam mixer draws only questions whose latest graded attempt was wrong, partially right, or guessed. It is derived from your existing session and review notes, so there is no extra state file and no scheduling algorithm.
- **Material covered:** Each set shows how many of its questions you have answered at least once (`5/7 practiced`), and the mixer can draw only material you haven't practiced yet. Meant for the last weeks before an exam, not for long-term spaced repetition.
- **Anki export via your agent:** The Study Hub copies a prompt that has your AI agent turn a set into an Anki text-import file (`exports/<quiz_id>-anki.txt`, Anki 2.1.54+). The plugin itself stays offline and needs no Anki add-on.
- **Lightweight review view (live-updating):** Automatically detects matching `reviews/<session_id>.md` files (updating live as soon as your AI agent writes one) and displays overall assessment, combined MC + open-answer score, per-question points, error-type badges, feedback, and recommended next steps right alongside your answers.
- **Strict validation + fix prompts:** Pinpoints exact file/line/`question_id` errors with a 1-click **Copy fix prompt for agent**.
- **Mobile: should work, but not tested yet.** The plugin uses only the Obsidian API (no Node.js or Electron), so it installs on mobile, but so far it has only been tested on desktop.

## Privacy & Local-First Design

Mockdown Exams runs **100% locally** inside your vault. It makes **no network requests**, collects **no telemetry**, requires **no accounts or API keys**, and only reads/writes plain Markdown notes inside your Obsidian vault.

- **Vault access:** The plugin looks through the list of notes in your vault (via Obsidian's metadata cache) to find quiz, session and review notes wherever you keep them. It only reads notes marked with `exam:` frontmatter and only writes its own session notes, FORMAT.md and AGENTS.md.
- **Clipboard:** Only written to, and only when you click a *Copy … prompt* button. The plugin never reads your clipboard.

## Installation

### From Community Plugins (once listed)

1. Open *Settings → Community plugins → Browse*.
2. Search for **Mockdown Exams**, install, and enable it.

### Via BRAT (Beta / Early Access)

1. Install **BRAT** from *Settings → Community plugins → Browse*.
2. Open BRAT settings → **Add beta plugin** → enter `kenanwienberg/obsidian-md-study-engine`.
3. Enable **Mockdown Exams** under *Settings → Community plugins*.

### Manual Installation

1. Download `main.js`, `manifest.json`, and `styles.css` from the [latest GitHub release](https://github.com/kenanwienberg/obsidian-md-study-engine/releases/latest).
2. Copy them into `<your-vault>/.obsidian/plugins/md-study-engine/`.
3. Reload Obsidian and enable **Mockdown Exams** under *Settings → Community plugins*.

## Development

```bash
npm install
npm run lint
npm test
npm run build
```

## Releasing

- **Stable:** bump with `npm version <x.y.z>`, then push the tag (or run the workflow below with the same version).
- **Automatic beta:** every push or merge to `main` publishes the next pre-release for BRAT, e.g. `0.2.6-beta.5` (next patch after `manifest.json`, next free beta number). Changes that only touch Markdown files or `LICENSE` are skipped. Auto betas are never marked as latest.
- **Release descriptions** are written by `scripts/release-notes.mjs`: merged PRs since the previous tag with their summary, the matching CHANGELOG section and a diff link. *Actions → Refresh pre-release descriptions → Run workflow* rewrites existing pre-releases (stable releases are never edited).
- **Manual pre-release:** on GitHub open *Actions → Release Obsidian plugin → Run workflow*, keep the branch on `main`, and enter a version newer than `manifest.json`, e.g. `0.2.6-beta.1`. It is published as a pre-release and never marked as latest.

## License

[MIT](LICENSE)
