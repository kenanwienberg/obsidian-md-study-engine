# Mockdown Exams

**[Install from the Obsidian Community Directory →](https://community.obsidian.md/plugins/md-study-engine)**

Turn your lecture notes into realistic mock exams. Your own AI agent (Claude Code, Codex, Cursor, Antigravity, …) writes the exam sets as Markdown and grades your free-text answers. No API key needed ([which agent?](#which-ai-agent-do-i-need)). Track exam dates and readiness in the Study Hub, take timed exams and practice the questions you missed.

**Want to study with Anki?** Sending flashcards directly to Anki and pulling review stats into Obsidian require **Anki Desktop running with the [AnkiConnect add-on](https://ankiweb.net/shared/info/2055492159) installed**. [Set up AnkiConnect](#set-up-ankiconnect). Mock exams and grading work without Anki.

*Formerly MD Study Engine. The plugin ID and the `md-study-engine` folder in your vault stay the same.*

![Study Hub: subjects, sets and how much you have practiced](docs/screenshots/01-hub.png)

---

## Features

**Exams**
- **Distraction-free exam view:** questions rendered natively by Obsidian (LaTeX, Mermaid, code, tables, callouts, `[[links]]`), floating translucent exam header with countdown and overtime, circular question navigator, `Cmd/Ctrl+S` and `1–9` shortcuts, autosave into a session note.
- **Three question types:** multiple choice (single or multi-select, shuffled, with an "unsure" toggle), free text with points and a rubric, and flashcards answered in your own words.
- **Math in answers:** write proofs and calculations with LaTeX (`$…$`, `$$…$$`). A live preview appears below the answer field, and the results view renders your answer the same way.
- **Write by hand:** print a running exam as a worksheet PDF with answer boxes, write on paper or a tablet, and save the filled-in PDF next to the session. Your agent grades the handwriting.
- **Works on phones:** a compact exam view with a slim header; abort and Save sit in the view's `⋯` menu.
- **Spoiler-free cover:** quiz notes and running sessions open behind a start screen, so answer keys stay hidden until you choose to edit the raw Markdown.

**Grading**
- **Instant multiple choice results** with a clear diff of what you picked and what was correct.
- **Free text graded by your agent:** one click copies a grading prompt; your agent writes a review note and the results view picks it up live (points, feedback, error types, next steps).
- **Grade everything at once:** the Study Hub shows how many submitted exams still wait for grading and copies one prompt that grades all of them.

**Practice**
- **Student dashboard:** the Study Hub shows one card per subject with a color-coded SVG readiness ring, an exam countdown, quick practice actions (**Mixed exam**, **Repeat mistakes**, **Not practiced**), an expandable **Sets** list, and a `⋯` menu for exam dates, Anki push, and archiving. Subjects with an upcoming exam come first, soonest first. See [Exam dates and readiness](#exam-dates-and-readiness).
- **Focus banner:** one recommended next step across all subjects (for example **Repeat mistakes (4)** for the subject with the nearest exam that isn't green yet), plus your sessions and questions of the last 7 days and how fresh your Anki stats are.
- **Weak topics and course parts:** each subject card lists its weakest tags (from exam mistakes and Anki struggles; click one to practice just that topic) and, for multi-part courses, coverage per part so a part without any sets stands out.
- **Exam mixer:** draw a mixed exam across subjects, sets, tags and question types, without creating extra quiz files.
- **Full-length mock exam:** one click draws an exam as long as the real one, split by course part as in your exam note.
- **Repeat mistakes:** draws only questions whose latest attempt was wrong, partial or guessed.
- **Material covered:** every set shows `5/7 practiced`; the mixer can draw only what you have not practiced yet.
- **Subjects and archive:** sets are grouped by subject folder; archive last semester's subjects to hide them.

**Agent workflow**
- **Study Hub and onboarding:** creates `FORMAT.md` and `AGENTS.md` (the contract your agent follows) plus a standalone validator and an optional demo set, and offers ready-to-copy prompts.
- **Installable agent skill:** ships [`.agents/skills/mockdown-exams/SKILL.md`](.agents/skills/mockdown-exams/SKILL.md) so compatible agents (Claude Code, Codex, Cursor, …) can load the full authoring, grading and drill workflow via `npx skills add kenanwienberg/obsidian-md-study-engine`.
- **Strict validation with fix prompts:** errors point to file, line and question ID, with a prompt your agent can use to fix them.

**Anki integration (optional)**
- **Send flashcards** with [AnkiConnect](#set-up-ankiconnect). Push one set, a whole subject or just the questions you missed. Later pushes update the same cards and preserve their review history.
- **Pull Anki stats** to save weak topics and difficult cards in `<subject>/anki-stats.md`. The exam mixer's **Struggled in Anki** filter uses this local report even after you close Anki.
- **Export a file manually** by asking your agent to create an Anki import file. This option works without AnkiConnect. The file tags each card with its `mse-id`, so a later push updates these cards instead of duplicating them.

<details>
<summary>More screenshots</summary>

![Exam mixer: draw a mixed exam across subjects and sets](docs/screenshots/02-mixer.png)
![Exam view with a diagram question](docs/screenshots/03-exam-diagram.png)
![Exam view with a code question](docs/screenshots/04-exam-code.png)
![Results overview after submitting](docs/screenshots/05-results-overview.png)
![Feedback from your AI agent per question](docs/screenshots/06-ai-feedback.png)

</details>

---

## Quiz frontmatter

Every exam set is a Markdown note with this frontmatter:

| Option | Type | Description | Example |
|---|---|---|---|
| `exam` | text, **required** | Marks the note as an exam set | `quiz` |
| `quiz_id` | text, **required** | Unique ID (`a-z0-9-`) | `web-sec-01` |
| `title` | text, **required** | Shown in the Study Hub and exam view | `Web Security Basics` |
| `format` | number | Format version | `1` |
| `tags` | list | Tags for every question in the set | `[security, http]` |
| `time_min` | number | Time limit in minutes (overtime is recorded) | `20` |
| `source` | text | Where the material comes from | `"[[Lecture 4]]"` |

> [!NOTE]
> Other properties (for example `aliases` added in Obsidian) are ignored. The full specification lives in `FORMAT.md`, which the Study Hub creates in your vault.

```yaml
---
exam: quiz
format: 1
quiz_id: web-sec-01
title: Web Security Basics
tags: [security, http]
time_min: 20
---
```

## Question syntax

Each question is a `##` heading with its ID, a few properties and `###` sections:

| Element | Syntax | Notes |
|---|---|---|
| Question heading | `## web-sec-01-001 – Cookie Flags` | ID must be unique across all sets; title optional |
| Type | `- type: mc` / `free` / `card` | Required |
| Points | `- points: 4` | Required for `free`, default `1` |
| Tags, source | `- tags: cookies, xss` / `- reference: Lecture 4, slide 12` | Optional |
| Options (`mc`) | `- [ ] wrong` / `- [x] correct` | 2–9 options; more than one `[x]` means multi-select |
| Sections | `### Question`, `### Options`, `### Solution`, `### Rubric`, `### Explanation` | Which ones are allowed depends on the type |

### Rules
1. Every question needs `### Question`; `mc` needs `### Options`, `free` and `card` need `### Solution`.
2. `free` questions should have a `### Rubric` so your agent grades consistently.
3. Question IDs use `a-z0-9-`, e.g. `<quiz_id>-001`.
4. No `##` or `###` headings inside question text, except inside code blocks.
5. Unknown section names (typos like `### Soluton`) are reported by the validator.
6. Sessions are written by the plugin; reviews are written by your agent with the same file name as the session.

---

## Installation

### From the Community Directory (recommended)
1. Open the [plugin page in the Obsidian Community Directory](https://community.obsidian.md/plugins/md-study-engine) and install it from there, or in Obsidian open *Settings → Community plugins → Browse* and search for **Mockdown Exams**.
2. Enable **Mockdown Exams** under *Settings → Community plugins*.

### Using BRAT (beta versions)
1. Install **BRAT** from *Settings → Community plugins → Browse*.
2. In BRAT choose **Add beta plugin** and enter `kenanwienberg/obsidian-md-study-engine`.
3. Enable **Mockdown Exams** under *Settings → Community plugins*.

### Manual installation
1. Download `main.js`, `manifest.json` and `styles.css` from the [latest release](https://github.com/kenanwienberg/obsidian-md-study-engine/releases/latest).
2. Copy them into `<your-vault>/.obsidian/plugins/md-study-engine/`.
3. Reload Obsidian and enable **Mockdown Exams**.

### Set up AnkiConnect

Direct integration is optional and disabled by default. It requires the desktop versions of Obsidian and Anki on the same computer for the default setup.

1. In [Anki Desktop](https://apps.ankiweb.net/), open **Tools → Add-ons → Get Add-ons**. Enter the [AnkiConnect code](https://ankiweb.net/shared/info/2055492159) `2055492159` and install the add-on.
2. Restart Anki and leave it running whenever you send cards or pull stats.
3. In Obsidian, open **Settings → Mockdown Exams → AnkiConnect**, enable **Send questions to Anki** and click **Test connection**. The default address is `http://127.0.0.1:8765`.
4. Choose **Push mistakes to Anki** in an exam result. After reviewing the cards in Anki, click **Pull Anki stats** in the Study Hub. Select **Struggled in Anki** in the exam mixer to practice the difficult questions again.

**Avoiding duplicate cards:** every pushed card carries an `mse-id:<question_id>` tag. Later pushes find cards by this tag anywhere in your collection and update them in place, so review history is kept, and changing **Root deck** moves them instead of copying them. Cards you imported yourself without this tag are not recognized, and a push adds a second copy next to them. To avoid that, either use the manual export prompt (it adds the tag), add the `mse-id:<question_id>` tag to your existing cards in Anki (their note type needs `Front` and `Back` fields, like Anki's Basic type), or delete the old copies after the first push.

---

## Usage

### Which AI agent do I need?

**File over app.** Your exam sets, sessions and reviews are plain Markdown files in your vault. Agents and apps come and go, but the files stay readable forever, and you can switch agents at any time.

You don't need an API key. You need an agent that can read and write files in your vault folder, and the AI subscription you already have is often enough:

- **Google:** [Antigravity](https://antigravity.google) (desktop app or `agy` CLI) works with a personal Google account, even on the free plan with a small weekly quota. The Gemini chat app is not enough: the web and phone apps can't open folders, and folder access in the desktop app is not available in the EU, UK or Switzerland.
- **OpenAI:** [Codex](https://chatgpt.com/codex) (desktop app or CLI) is included in ChatGPT plans, including the free plan with lower limits.
- **Anthropic:** [Claude Code](https://claude.com/product/claude-code) or Cowork in the Claude desktop app need a paid plan (Pro or higher).
- **Others:** any agent with file access works, for example Cursor or GitHub Copilot's agent mode in VS Code.

Plans and limits change often, so check the provider's page for what's current.

### 1. Set up the agent files (or install the skill)
Open the Study Hub (graduation-cap icon in the ribbon). It creates `md-study-engine/FORMAT.md` and `md-study-engine/AGENTS.md` and can add a demo set. Point your agent at these two files — or install the bundled skill directly in your coding agent:

```bash
npx skills add kenanwienberg/obsidian-md-study-engine
```

### 2. Let your agent create sets
Ask your agent to turn your lecture notes into a set in `<subject>/quizzes/`. A complete example:

```markdown
---
exam: quiz
format: 1
quiz_id: web-sec-01
title: Web Security Basics
tags: [security, http]
time_min: 15
---

## web-sec-01-001 – Cookie Flags
- type: mc
- tags: cookies, xss

### Question
Which `Set-Cookie` attribute prevents JavaScript from reading the cookie?

### Options
- [ ] Secure
- [x] HttpOnly
- [ ] SameSite=Strict

### Explanation
`HttpOnly` blocks client-side script access to the cookie.

## web-sec-01-002 – CSRF Defense
- type: free
- points: 3

### Question
Name two server-side defenses against CSRF and explain why each works.

### Solution
1. Anti-CSRF tokens validated per session or request.
2. `SameSite` cookies combined with `Origin`/`Referer` checks.

### Rubric
- 1 pt per defense (max 2)
- 1 pt for explaining why a cross-site attacker cannot bypass them

## web-sec-01-003
- type: card

### Question
Explain in your own words what Perfect Forward Secrecy guarantees.

### Solution
A leaked long-term server key does not expose past sessions, because each session uses an ephemeral key exchange.
```

> [!TIP]
> Run *Validate all quiz notes in vault* from the command palette after your agent writes new sets.

### 3. Take the exam
Open a set and press **Start mock exam**, or build a mixed exam with **Custom exam mixer** in the Study Hub. Answers are autosaved to `<subject>/sessions/`.

### 4. Get graded
After **Submit**, multiple choice is graded instantly. Click **Copy grading prompt** and paste it into your agent; it writes `<subject>/reviews/<session_id>.md`.

### 5. Results and review
The results view shows your score, the agent's feedback per question and recommended next steps. Use **Repeat mistakes** or **Not practiced yet** in the mixer for the next round.

**Write by hand.** While an exam runs, **Create worksheet PDF** writes a worksheet note (questions, MC tick boxes, large answer boxes, one page per free-text question) and opens Obsidian's *Export to PDF*. Fill it in on paper or a tablet, then save the filled-in PDF in the session's folder with a file name that starts with the session ID. On submit, every free-text and flashcard answer you did not type links to that PDF, and the grading prompt tells your agent to read only the PDF and skip the MC pages.

Free-text answers always need a grade, even when blank. Cards only need one when answered.
A blank exam card earns zero. A blank practice card is skipped and excluded from the maximum.
A missing MC result is marked unresolved. Check the source quiz before the next attempt.
The Hub and results view show only graded points while a score is incomplete. Final percentages
require a complete score and a positive maximum.

### Exam dates and readiness
Each subject card in the Study Hub shows a countdown to its exam. The date comes from:

1. a date you set by clicking the countdown (stored in the plugin settings, wins if present), or
2. an `exam_date` property on a note in the subject folder, for example `Wirtschaftsrecht/Klausur Wirtschaftsrecht.md`:

```yaml
---
exam_date: 2027-06-17   # YYYY-MM-DD
exam_time: "09:00"      # optional, shown in the tooltip ("09:00–11:00" also works)
exam_minutes: 120       # optional, length of the real exam
---
```

**Full-length mock exam.** When the exam note gives the length (`exam_minutes`, the German `dauer_min`, or an `exam_time` range such as `"09:00–11:00"`), the subject card shows **Mock exam (120 min)**. It opens the mixer with that many points (1 pt = 1 min) and the real time limit, split by course part using the `weight` of each part (equal shares without weights). If the sets hold fewer points than the real exam, the time limit shrinks to match.

Notes directly in the subject folder take priority over nested ones; with several dates, the earliest upcoming one is used. Clearing a manual date falls back to the note.

The readiness light combines what the plugin already knows:

| Signal | Score (0–100) |
|---|---|
| Mock exams | `40 % × share of questions practiced + 60 % × accuracy` (latest graded attempt per question, smoothed so 1 of 1 correct counts as 67 %) |
| Anki (from `anki-stats.md`) | strong cards count 100 %, learning 60 %, struggling 20 %, unseen 0 % |
| Both | `60 % mock exams + 40 % Anki` |

**Green** from 75 (needs at least half the questions practiced), **red** below 45 (only once there are at least 5 graded questions or 10 reviewed Anki cards), **yellow** otherwise, and grey while nothing is practiced yet. The exam date never changes the light: a close exam only highlights cards that are not green yet (**Exam soon**). Hover the score for the breakdown.

**Course parts.** If a module has two or more parts, its card shows coverage per part. Parts come from a `parts` list on the exam note, otherwise from subfolders of `quizzes/`, otherwise from the module's content folders (e.g. `Wirtschaftsrecht/Handels und Gesellschaftsrecht/`). Sets are matched by folder, then by tag, then by words of the part name in the set's tags, title, source or ID (umlauts are folded, so `Währung` matches `waehrung`). Weights are shown as each part's share:

```yaml
---
exam_date: 2027-06-17
parts:
  - name: Handels und Gesellschaftsrecht
    tags: [handelsrecht, gesellschaftsrecht]   # optional
    weight: 60                                 # optional
  - name: Arbeits und Insolvenzrecht
    folder: Arbeits und Insolvenzrecht         # optional, relative to the module
    weight: 40
---
```

---

## Validate agent output

Run **Initialize agent files** to add the standalone `validate.cjs` to your shared study folder.
The plugin never adds this file on its own. If it is missing, the Study Hub shows it and you can add it with one click.
On plugin load, unmodified copies installed by the plugin are updated using a SHA-256 checksum. Modified or unrelated copies are preserved.
Why a script in your vault: your agent can check its own output in one command instead of re-reading FORMAT.md, which saves tokens and catches format errors before you open the result.
The Study Hub setup panel shows the validator status. Click it to copy its path. If it differs from
the bundled version, move it aside and initialize again to install the bundled copy.
The plugin never executes the CLI. Use a trusted copy with Node.js 18.3+ from your vault root.
No npm install is needed in the vault.

```sh
node md-study-engine/validate.cjs "Economics/quizzes/practice.md"
node md-study-engine/validate.cjs --strict --json "Economics/reviews/2026-12-16_1803_practice.md"
node md-study-engine/validate.cjs --vault . --strict
```

- Pass one or more files, or use `--vault <folder>` to scan Markdown recursively and check duplicate quiz and question IDs across the scanned files. Hidden folders, symlinks and node_modules are skipped. The CLI only reads files.
- Reviews require the matching filename in a sibling `sessions/` or `sitzungen/` folder. Standard mode reports skipped review entries as warnings.
- `--strict` requires free-question rubrics, matching session and review filenames, a submitted session, grades for all free answers and answered cards, feedback, and 2–5 recommendations tagged with session topics. It checks optional overall totals and treats review notices as errors. Simple rubric sums are advisory. Variable weights and free-form prose require human judgment.
- Error slugs are checked in strict mode when a catalog exists. Use `--catalog <file>` to override lookup in the subject folder and then beside the CLI (`error-types.md` or `fehlertypen.md`, one `- slug: description` per line).
- `--json` emits counts and diagnostics on stdout. Exit status 0 means no errors, 1 means validation failed, 2 means invalid invocation or scan failure.

Developers can run `npm run build:cli` to produce `dist/validate.cjs`. The plugin build embeds the same bundle as text.

### Read-only queries for agents

Run the same CLI from the vault root, or set `--vault <folder>`. Omit `--json` for plain text.

```sh
node md-study-engine/validate.cjs pending-reviews --json
node md-study-engine/validate.cjs profile --subject "Fall 2026/Economics" --json
```

- **pending-reviews** lists submitted sessions needing attention, with relative session and review paths.
  Grade only `pendingAnswerIds`. Check `invalidEntries` before editing a review. Unresolved MC results
  appear separately in `unresolvedMcIds` and do not require agent points.
- **profile** groups submitted attempts by subject. It uses the Hub's coverage, latest grades, readiness
  and weak topics (including local Anki reports). Coverage is a fraction. Attempts exclude skipped
  practice cards. A guessed correct MC still counts as weak for practice. `repeatedWeak` counts
  historical weak attempts, even if the latest answer was correct. Recommendation references give the
  review path, one-based list position and tags matching currently weak exam questions.
- **Scope.** `--subject` selects an exact vault-relative subject folder (use `.` for the root).
  Both queries scan the vault so central mixed exams can be split by source question ID. Unmatched
  or ambiguous answers count toward the vault-wide `unassignedAnswers` and are excluded from subject
  reports. Use unfiltered `pending-reviews` to include them. Preserve other subjects' entries in mixed reviews.
- **Output.** JSON reports use `version: 1`. Both commands omit answer text, solutions and feedback.
  They write no files and make no network requests. Exit 0 includes successful queries with outstanding
  grades. Exit 1 indicates scan issues in a partial report, and exit 2 indicates a usage or fatal error.

## Privacy and permissions

- **Local only:** no telemetry, no accounts or API keys, and no external servers. The one optional exception is the opt-in AnkiConnect push (off by default, desktop only): it sends your questions to, and reads review statistics from, the AnkiConnect add-on of your own Anki, by default at `http://127.0.0.1:8765` on your machine. Nothing is sent unless you click a push button or run the push or pull command.
- **Vault access:** the plugin goes through the list of notes in your vault (Obsidian's metadata cache) to find exam sets, sessions, reviews, `exam_date` notes and `anki-stats.md` reports wherever you keep them. It reads only those study notes and writes only its own session notes, `anki-stats.md` (when you pull Anki stats), `FORMAT.md`, `AGENTS.md`, `validate.cjs` and the optional demo set.
- **Clipboard:** written only when you click a *Copy … prompt* button. The plugin never reads your clipboard.
- **Mobile:** should work, but not tested yet. The plugin uses only the Obsidian API (no Node.js or Electron) and has so far been tested on desktop.
- **Store scan notes:** the community directory's automated scan reports Node.js modules (`node:fs`, `node:path`, `node:util`) and direct filesystem access. Both come from the agent validator in `src/cli/`. It is a separate Node.js program: the plugin build embeds it as plain text and writes it to `validate.cjs` only when you click *Initialize agent files*. Obsidian never runs it. Your agent runs it with `node`, and it only reads the files you pass to it. The scan's base64 notice (`atob`/`btoa`) comes from the `yaml` parser library's support for binary values, not from code that hides anything.

---

## Development

```bash
npm install
npm run lint
npm test
npm run build
```

Branches: `dev` is the working branch, `main` only holds released code.

- Pull requests target `dev`. Every merge to `dev` publishes the next beta for BRAT (e.g. `0.4.1-beta.2`).
- For a stable release, bump the version on `dev`, open a pull request from `dev` into `main` and merge it. The merge publishes the stable release for the `manifest.json` version automatically (the community directory reads `manifest.json` from `main`, so `main` must never name a version without a release). If that run fails, start *Actions → Release Obsidian plugin* on `main` with the same version.

Release notes come from `scripts/release-notes.mjs` and the CHANGELOG.

## License

[MIT](LICENSE)
