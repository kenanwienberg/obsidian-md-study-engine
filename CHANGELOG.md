# Changelog

All notable changes to **Mockdown Exams** (Obsidian plugin, formerly MD Study Engine) are documented in this file.

## [Unreleased]

## [0.5.1] - 2026-12-27

Check and correct what your agent read from your handwriting, and get a warning when a quiz changes while you are taking it.

### Added
- Warning when source questions change during a running exam: resuming, submitting and the results view name the questions whose text, options, points, solution or rubric were edited since you started. Each answer in a session note stores a short `source_hash` for this, which does not reveal the solution. Sessions started in older versions keep working without the check.
- Handwritten answers are transcribed once: the grading prompt asks the agent to write what it read into a `### Transcription` section of the review (with `[?]` for illegible parts). The results view shows it under "Read from your handwriting" with "Correct transcription" (opens the review at that answer) and "Copy regrade prompt" (regrades from the corrected text without reading the PDF again). Older versions ignore the new section.

### Changed
- The exam view's code is split into a controller and separate renderers with their own tests.
- Phone exam view: hiding the question navigator while you type now uses a class set on focus instead of a CSS `:has()` selector, which the community directory flags as a performance risk. Behaviour is unchanged.
- README explains the community directory's scan notes (Node.js modules, filesystem access, base64) and the new CONTRIBUTING.md describes how to contribute.
- Merging into `main` now publishes the stable release for the `manifest.json` version automatically, so the community directory never sees a version without a matching release. The manual release button stays as a fallback.

## [0.5.0] - 2026-12-16

Practice like the real exam: full-length mock exams from the exam note, handwritten answers via a printable worksheet, LaTeX in answers, a compact exam view on phones, one prompt for all ungraded exams, a standalone validator for agents and one consistent scoring rule.

### Added
- Full-length mock exam per subject: **Mock exam (N min)** on the subject card reads the exam length from the exam note (`exam_minutes`, `dauer_min` or an `exam_time` range) and draws that many points with the real time limit, split by course part weights.
- `exam_time` accepts a range such as `09:00–11:00` (the start is shown in the tooltip).
- Standalone validator `validate.cjs` in the shared study folder: agents check quizzes and reviews with `--strict --json` and query `pending-reviews` and `profile` read-only. Added only by "Initialize agent files"; unmodified plugin copies update automatically on load.
- Study Hub shows the validator status and copies its path on click.
- Answers with LaTeX (`$…$`, `$$…$$`) show a live rendered preview below the answer field, so proofs and calculations can be checked while typing.
- Write by hand: an in-progress exam can create a printable worksheet (questions, MC tick boxes, large answer boxes; free-text questions get their own page) through Obsidian's Export to PDF. Save the filled-in PDF next to the session with a name starting with the session ID; on submit, untyped free-text and flashcard answers link to it, and the grading prompts tell the agent to read only that PDF and skip MC pages.
- Compact exam view on phones: a slimmer header, with abort and Save moved into the view's `⋯` menu.
- Study Hub shows how many submitted exams still have ungraded answers ("Grade N pending") and copies one prompt that grades them all, including exams older than the six results listed.

### Changed
- The results view renders your free-text and flashcard answers as Markdown, so LaTeX, lists and code show the way you wrote them.
- One scoring rule for Hub, note banner and results view. A session shows a percentage only once every answer is graded.
- Blank flashcards score zero in exam mode and count as mistakes. In practice mode they are skipped and excluded from the maximum.
- MC answers without a recorded result are shown as unresolved instead of wrong.
- README explains the Anki Desktop and AnkiConnect requirements.
- Anki settings and README explain that only cards with an `mse-id:` tag are recognized and updated, and how to avoid duplicates of cards imported by hand.
- **Push mistakes to Anki** now tags the pushed notes `mse-mistake` and makes their cards due today, so they show up right away even if the set was pushed before. Normal set pushes never reschedule.
- The manual Anki export prompt adds the `mse-id:<question_id>` tag, so a later AnkiConnect push updates these cards instead of duplicating them.
- Development moves to the `dev` branch: every merge there publishes a beta for BRAT, `main` only receives stable releases.
- CI and release workflows use Node 24 versions of their actions (`actions/checkout@v7`, `actions/setup-node@v7`, `softprops/action-gh-release@v3`).

### Fixed
- Open results tabs now refresh scores and feedback when an agent edits an existing review.

## [0.4.0] - 2026-12-16

Major study-workflow and visual upgrade: the Study Hub becomes a full Student Dashboard with SVG readiness rings, exam countdowns, a Focus banner, course-part coverage and weak-topic drills, paired with optional two-way AnkiConnect integration (push flashcards + pull review stats) and a calm, Obsidian-theme-native Apple HIG redesign across every view.

### Added
- **Student dashboard:** the Study Hub now shows one card per subject instead of collapsible folder groups. Each card features a color-coded SVG readiness ring (green / yellow / red / not started) with tooltip breakdown, compact metric lines for mock exam progress (`78% correct · 18/79 practiced · 4 weak`) and Anki card states, quick practice actions (**Mixed exam**, **Repeat mistakes (N)**, **Not practiced**), an expandable **Sets (N)** list, and a `⋯` overflow menu (*Set exam date…*, *Push all sets to Anki*, *Open exam note*, *Archive subject*). Readiness combines mock exams (coverage and smoothed accuracy of each question's latest graded attempt) with `anki-stats.md` (60/40 when both exist). Cards are sorted by upcoming exam date, then alphabetically.
- **Exam countdown per subject:** set an exam date by clicking the countdown on a subject card (or via `⋯ → Set exam date…`), or add `exam_date: YYYY-MM-DD` (optional `exam_time`) to a note in the subject folder. Folders with an `exam_date` note appear on the dashboard even before their first quiz set exists (with an **Open exam note** button). Manual dates are stored in plugin settings (`subjectExamDates`) and take priority. The countdown turns yellow at 14 days, orange at 3 and red on exam day; cards that are not green yet get an **Exam soon** highlight. The exam date never changes the readiness color. The hub refreshes automatically when `exam_date` notes or `anki-stats.md` reports change.
- **Focus banner & 7-day activity strip:** above the subjects, the dashboard recommends one clear next step — subjects with an exam within two weeks that aren't green first (soonest exam first), then other upcoming exams, then subjects with mistakes or Anki struggles. Its single prominent button opens the matching mixer preset (**Repeat mistakes (N)**, **Drill Anki struggles (N)**, **Practice new questions**, **Mixed exam**) or the exam note of a subject without sets; when everything is green it says **On track**. A strip below shows sessions and answered questions of the last 7 days and Anki stats freshness (flagged after 14 days), with a **Pull** button when AnkiConnect is enabled.
- **Weak topics per subject:** each card lists up to three `#tag (N)` pills counting questions that were wrong in mock exams or are struggling in Anki (`struggling_ids` from `anki-stats.md`). A tag on every question of the subject (usually its name) is omitted in favour of specific topics. Clicking a pill opens the mixer for that subject with the tag selected. The mixer preset also supports `tags` and `onlyAnkiStruggling`.
- **Coverage per course part:** modules with two or more parts show one hairline progress row per part with practiced/total and weak count; parts without sets are highlighted as **No sets yet** (and empty multi-part cards omit the duplicate top *No sets yet* line). Parts come from a `parts` list on the exam note (supporting `tags`, `folder`, `weight`), else from subfolders of `quizzes/`, else from the module's content folders. Sets match by folder, tag, or words of the part name (umlauts folded).
- **Optional AnkiConnect push (desktop, off by default):** enable AnkiConnect in plugin settings to push a quiz set (from the Study Hub, note cover/banner, or the *Push quiz set to Anki* command), a whole subject (**Push all sets to Anki** in the subject card's `⋯` menu — one notice, one sync, shared questions deduplicated), or only missed/weak questions from an exam result straight to a running Anki instance. Uses Obsidian's `requestUrl` (no CORS setup needed), creates a language-independent `Mockdown Exams` note type, updates existing notes in place via `mse-id:<question_id>` tags without writing IDs into your Markdown notes (keeping review/FSRS history intact), supports an optional **Root deck** prefix (moving existing tagged cards cleanly when changed), and can trigger AnkiWeb sync afterwards.
- **Pull Anki stats (desktop):** with AnkiConnect enabled, the *Pull Anki stats* command and Study Hub button read lapses, Again/Hard rates, intervals and review times of pushed cards and write `<subject>/anki-stats.md` (weakest topics, struggling and unseen questions; no `exam:` key, so it is never treated as a quiz). The Custom Exam Mixer gains a **Struggled in Anki** focus option whenever such a report exists, working offline and combining with the other focus options.
- **Installable AI agent skill:** added `.agents/skills/mockdown-exams/SKILL.md` (with `references/format.md`) so coding agents can install the authoring, grading, and follow-up drill workflow via `npx skills add kenanwienberg/obsidian-md-study-engine`.

### Changed
- **Visual & UX redesign (Obsidian-native Apple HIG):** redesigned the Study Hub, Exam Runner, Results/Review view, Modals, and Spoiler-Free Cover around a theme-native `--mse-*` token layer that inherits your active Obsidian theme (Light & Dark, Default, Minimal, Cupertino, custom accent). Highlights include SVG readiness rings, a floating translucent Liquid Glass exam header with scroll-edge fade, strict single-CTA discipline (Focus banner owns `mod-cta`), grouped inset lists without 3px side-stripes, WCAG AA+ contrast-calibrated status colors in Light and Dark modes, clean Lucide icons, 44px mobile touch targets, keyboard `:focus-visible` rings, scoped theme-safe button specificity (zero `!important`), and full `prefers-reduced-motion`, `prefers-reduced-transparency`, and `prefers-contrast` support.
- **In-progress session notes no longer contain the answers.** MC answer letters (`correct`), `### Reference Solution` and `### Grading Rubric` are now copied from the source quiz when you submit, so opening the raw note during a run (preview, search, another plugin) can't spoil it. Submitted sessions look exactly as before, so agent grading is unchanged. Older in-progress sessions that already contain the answers keep working. If an MC question's source can't be found at submit, it is marked **Not auto-graded** instead of counted wrong. `FORMAT.md` describes this for new vaults; existing `FORMAT.md` files are not rewritten.
- **The Study Hub updates automatically** when quizzes, sessions, reviews, `exam_date` notes, or `anki-stats.md` reports change (for example when your agent writes a review), preserving scroll position and filter focus. Hidden hub tabs catch up as soon as they are shown.
- **Updated plugin description** in `manifest.json` and `README.md` to reflect the Student Dashboard, weak-topic drills, and AnkiConnect workflow.

### Fixed
- **No flash of solutions in notes Obsidian hasn't indexed yet** (just created, or opened at startup): the spoiler cover mounts immediately and is lifted only once the note is known not to be an open quiz or in-progress session.
- **Renaming or moving an open session note** no longer leaves the exam tab pointing at the old path: abort and delete find the tab, and the restored workspace opens the right note.
- **Answers are no longer dropped silently on close** when autosave was blocked because the session note changed elsewhere: a sticky notice offers **Overwrite note with my answers** or **Copy answers**.
- **Faster hub and exam loading:** parsed quiz notes are cached until they change, and opening a mixed custom exam scans the vault's quizzes once instead of twice.
- **Disabled buttons no longer show a loading cursor** (`cursor: progress` now applies only while an action is actively running).

## [0.3.3] - 2026-12-16

### Added
- **Archive or delete results:** Each card under **Recent results & reviews** has an **Archive** button (default) and a small delete button. Archiving only hides the card in a collapsed **Archived results (n)** section with **Restore**; the session and review notes stay untouched, so your agent can still analyse them and they keep counting as practiced and for **Repeat mistakes**. Deleting asks first, then removes the session note and its review note (as set under Files and links → Deleted files); its questions then count as not practiced and are no longer repeated as mistakes. Archived results are stored as session IDs in the plugin settings (`archivedSessionIds`).

### Fixed
- **MC-only results were always green** in both the Study Hub and the results view, even at `0 %`. Both badges now show the percentage and use consistent score thresholds (green from 75 %, accent from 50 %, error/warning below).
- **Closing a results tab no longer writes back to disk:** `ExamView.onClose()` now flushes autosave only for `in_progress` sessions, and deleting a result that is open in a tab cleanly discards the view before trashing the file.
- **No duplicate toast on submit:** Submitting an exam no longer shows an extra "Exam progress saved to vault." notice right before the submission confirmation.
- **Quick quiz picker respects archived subjects:** Archived subject folders are now filtered out of *Open quiz picker* just like in the Study Hub and exam mixer.
- **Cold-cache session scans:** Concurrent vault scans from the Study Hub now share one in-flight pass instead of parsing session notes multiple times on first render.
- **Release workflow:** Auto-beta publishing skips commits that bump `manifest.json` to an unreleased stable version (preventing empty phantom pre-releases), runs `typecheck:minapp`, and stable GitHub release notes use the curated CHANGELOG section directly.

## [0.3.2] - 2026-12-15

### Changed
- **New name: Mockdown Exams** (formerly MD Study Engine) in the plugin list, the Study Hub and exam tabs, the ribbon tooltip, the settings button tooltip, README and the FORMAT.md / AGENTS.md / demo quiz templates. The plugin ID `md-study-engine`, the shared `md-study-engine` folder in your vault and all file formats stay the same, so updates and existing notes keep working. Existing FORMAT.md and AGENTS.md files are not rewritten.

## [0.3.1] - 2026-12-15

Fixes for the community directory review. No new features.

### Fixed
- **Aborting a run follows your "Deleted files" setting:** the session note is removed with `FileManager.trashFile` instead of `Vault.trash`, so Obsidian's choice (system trash, `.trash` folder or delete permanently) is respected.
- **Settings appear in Obsidian's settings search (1.13+):** the settings tab now provides declarative setting definitions; older Obsidian versions still get the same rows rendered the classic way.
- **CSS:** the mixer rows use `gap` instead of `column-gap`, which the review's CSS check flagged as a partially supported multi-column feature.

### Changed
- **Minimum Obsidian version is now 1.6.6** (needed for `FileManager.trashFile`). Older Obsidian versions keep getting 0.3.0.
- **Signed build provenance:** releases attach GitHub artifact attestations for `main.js`, `manifest.json` and `styles.css`.
- README explains why the plugin lists the notes in your vault and when it writes to the clipboard.
- README no longer claims mobile support: it should work on mobile but has not been tested yet.

## [0.3.0] - 2026-12-15

First release for the Obsidian community directory. Minor version bump because the betas since 0.2.5 added features (exam mixer, material covered, repeat mistakes, subject archive); this last step only fixes bugs. Files stay compatible with 0.2.5.

### Added
- **Archive subjects:** Each subject row in the Study Hub has a small archive button. An archived subject (e.g. last semester's) disappears from the hub and the exam mixer; your files, sessions and reviews stay untouched. A collapsed **Archived (n)** section below the subjects lists them with a **Restore** button. Stored as a list of folder paths in the plugin settings (`archivedSubjectFolders`).
- **Material covered:** Every set in the Study Hub and in the exam mixer shows how many of its questions you have already answered in a submitted session (e.g. `5/7 practiced`, set runs and mixed exams alike). A new mixer toggle, **Only material I haven't practiced yet**, draws only those questions; together with **Repeat mistakes** it draws everything still open. Derived from your session notes, no extra state file. Deleting a session makes its questions count as not practiced again.

### Changed
- **Collapsible subjects in the Study Hub:** The Sets list is grouped by subject like the exam mixer (folder name, full path in small grey text) and every subject starts collapsed. Each subject header shows its number of sets, questions and how much you have practiced (e.g. `3 sets · 30 q · 4/30 practiced`), plus two buttons: **Mixed exam** opens the exam mixer with that subject already selected, **Not practiced yet** additionally turns on "Only material I haven't practiced yet" (disabled once everything is practiced). The section is now called **Subjects**. Expanded subjects stay open across refreshes until Obsidian restarts. While you type in the filter, every subject with matches opens automatically.
- **New tagline** in the plugin description and README: "Turn your lecture notes into mock exams. Get graded by your agent. Repeat what you missed."
- **Tidier Study Hub header:** Once FORMAT.md and AGENTS.md exist and you have at least one set, the **How it works & AI Agent Setup** box is hidden; a small **?** button at the end of the header row opens the same guide (including the setup and prompt buttons). During first-time setup, or while an agent file is missing, the guide stays open as before. The large "MD Study Engine" heading and tagline are gone, since the tab and view header already show the name. The green "Agent files ready" badge is gone; a missing file is now named in an orange badge (e.g. `AGENTS.md missing`).
- **Faster history scans:** Session and review notes are parsed once and kept in memory until the file changes (checked by modification time and size), so the Study Hub, note banners and the mixer no longer re-parse every session on each refresh. Reviews outside the default folder are found through one index per scan instead of a vault-wide search per session. Nothing is written to disk. Measured on a synthetic vault with 1000 sessions and 3000 other notes: about 460 ms for the first scan, about 30 ms for each scan after that.

### Fixed
- **Submitting no longer reports success when the session note could not be saved:** if the write fails, the exam stays open with your answers (still in progress) and you can submit again. Before, the view showed the results while the note on disk stayed `in_progress`.
- **Autosave no longer overwrites changes made elsewhere:** if the session note was changed outside the exam view since it was loaded (sync from another device, an agent, the Markdown editor), autosave leaves it alone, shows "Not saved: note changed elsewhere" and explains how to continue. **Save**, `Cmd/Ctrl+S` and **Submit** still write your answers on purpose. Writes now go through `Vault.process` (atomic).
- **Exam timer ran slow in the background:** time is now measured by the clock instead of by counting timer ticks, which Obsidian throttles or pauses in the background (especially on mobile). A gap longer than 15 minutes (device asleep) is not counted.
- **Extra frontmatter fields no longer break a set:** fields the plugin does not know, e.g. `aliases` or `cssclasses` added through Obsidian's Properties, are ignored instead of making the set invalid. FORMAT.md still asks agents not to add them, because 0.2.5 rejects them.
- Styling without `!important` and without inline styles (progress bar uses a CSS variable), as the community plugin review expects.
- **Primary buttons in the Study Hub were grey:** A general hub button style outranked Obsidian's accent class, so **Custom exam mixer** (and the other primary buttons) never showed the accent colour, and the green/orange click feedback did not show either. The mixer is now the accent-coloured (violet by default) main button.
- **Focus section in the exam mixer:** The heading now sits on its own line and both options are listed one below the other, like the other sections.
- **Custom mixed exam dialog stayed half-rendered in 0.2.6-beta.2:** the match count, tag list and pool summary stayed empty because a field named `selection` clashed with a property Obsidian's `Modal` sets when it opens. Renamed; the test stand-in now mimics that behavior.
- **Custom mixed exam starts with nothing selected:** Previously every quiz in the vault was pre-selected when the dialog opened.
- **Vault-unique session IDs:** New sessions now get an ID that no other session or review in the vault uses (previously only the target `sessions/` folder was checked), so same-minute mixed exams in different modules can no longer share an ID and pick up each other's review.
- **Stricter review/session lookup:** The vault-wide fallback now prefers notes whose frontmatter `session_id` matches, uses a bare filename match only when no note declares that ID, and picks the match closest to the session (or review) folder.
- **`versions.json` matches the released manifests:** 0.2.2 to 0.2.5 now map to Obsidian 1.5.1, as their `manifest.json` declared.

### Changed
- **Subject picker in the custom mixed exam:** Each subject row shows the folder name (the folder above `quizzes/`, e.g. `Algorithms`) with the full path in small grey text, instead of the whole path. Rows show only question counts (`79 q`); a partly selected subject shows a dash and e.g. `62 of 79 q`. Counts sit in one right-aligned column that never wraps, and checkboxes line up with the first line of long titles. Quizzes are listed in lecture order: by folder, then by the first number in the title (1, 2–3, 4, 5), also in the Study Hub. The `Select all` button is gone (`Clear` stays). Point presets are now `10 pts`, `20 pts` and `40 pts` (default 40); larger exams can still be typed in. Balancing for combined exams now works per subject folder, so quizzes saved directly in a subject folder and in its `quizzes/` subfolder count as one subject.
- Modal titles use `titleEl.setText()` instead of `Modal.setTitle()`, which is missing from the Obsidian 1.4.11 API typings and may not exist in Obsidian 1.5.1.
- Release workflow also accepts pre-release tags such as `0.2.6-beta.1`: they are published as GitHub pre-releases (never marked latest) with the tag stamped into the released `manifest.json`, so BRAT can install them while `main` keeps the last stable version.
- **Detailed release descriptions:** Every release now explains what is new since the previous tag: each merged pull request with its title, link and summary, plus the matching CHANGELOG section (for betas everything planned for the next version, folded away) and a link to the full diff. Written by `scripts/release-notes.mjs` in the release workflow. A new workflow, **Refresh pre-release descriptions**, rewrites existing pre-releases in this format when the format changes or when started by hand; stable releases such as 0.2.5 are never edited.
- **Automatic beta on every merge:** each push to `main` (except Markdown-only or `LICENSE`-only changes) publishes the next pre-release, e.g. `0.2.6-beta.5`, so BRAT updates without a manual release. Releases run one at a time so two quick merges never get the same number. Stable releases are still started by hand.
- Release workflow can be started by hand from the Actions tab (**Run workflow** on `main`, enter a version such as `0.2.6-beta.1`); it refuses versions whose tag already exists.
- CI checks that `manifest.json`, `package.json` and `versions.json` agree (`npm run check:versions`, also in the release workflow) and type-checks `src/` against the Obsidian 1.4.11 API typings (`npm run typecheck:minapp`).

## [0.2.5] - 2026-12-15

### Added
- **Point-budget & combined-exam support in Custom Exam Mixer:**
  - Switch between drawing by **Target total points** (with 1-click `30 pts / 30 min`, `60 pts / 60 min`, and `120 pts / 120 min` presets) or by **Question count**.
  - **Auto time limit (`1 pt = 1 min`):** Automatically sets the exam countdown to `Math.ceil(drawnPoints)` minutes (overrideable with manual minutes or untimed).
  - **Multi-subject balancing:** When two or more subject folders are selected, automatically splits the target points or question count evenly across folders (ideal for combined exams like `2 × 60 pts = 120 min`).
  - Live pool breakdown showing available questions, total points, and `MC · Free · Card` counts.

## [0.2.4] - 2026-12-15

### Fixed
- Fixed an Obsidian `DOMTokenList` error in `CustomExamModal` (`addClass("mse-modal", "mse-mixer-modal")`) that prevented the mixer modal body from rendering.

## [0.2.3] - 2026-12-15

### Added
- **Custom Exam Mixer (`CustomExamModal`):** Build randomized mixed exams across folders, quizzes, question types (`mc`, `free`, `card`), and topic tags in memory — zero throwaway quiz files created on disk.
- **Module-aware session placement for mixed exams:** Same-module mixes save straight into `<module>/sessions/`; cross-module mixes cleanly fall back to `<studyFolder>/sessions/` with a live destination indicator.
- **Per-question lookup in `ExamView`:** Resolves `### Explanation` and `shuffle` metadata by `question_id` for `quiz_id: custom` sessions.
- Added **Custom exam mixer** button in the Study Hub and Command Palette entry (`Build custom mixed exam`).

## [0.2.2] - 2026-12-15

### Added
- **Lightweight Review View (live-updating):** Automatically detects matching `reviews/<session_id>.md` files (updating live via `app.vault.on` as soon as an AI agent writes or edits a review) and renders combined MC + open-answer score, overall assessment, recommended next steps with tag pills, per-question point badges, error-type badges, Markdown feedback, and read-only agent suggestions right alongside your answers.
- **Fault-tolerant review parser (`src/formats/review.ts`):** Supports canonical English and legacy German (`lernapp: bewertung`) review files, skips malformed entries with clear notices, and computes combined scores (`computeSessionScore`).
- **Review Note Banner & Study Hub history:** Opening a `reviews/<id>.md` note shows a 1-click **Open Results & Review view** banner, and the Study Hub displays **Recent results & reviews** with live status/score pills.
- Added Obsidian ESLint rules, CI check workflow, and automated GitHub Release workflow.

## [0.2.1] - 2026-12-15

### Changed
- **Pure infrastructure scope:** Removed bundled `error-types.md` generation and UI chips from the plugin; the plugin now ships strictly `FORMAT.md` and `AGENTS.md`.
- **Agent memory guidance in `AGENTS.md`:** Added a *Tracking Recurring Mistakes* section recommending that the user's AI agent check for an existing mistake-log / `error-types.md` (module folder first, then central) and maintain one per module or centrally if desired.
- **Complete Session Format docs in `FORMAT.md`:** Added Section 3 documenting the plugin-written `sessions/<session_id>.md` format (`## <answer_id>`, blockquote `### Answer`, `### Reference Solution`, `### Grading Rubric`).

## [0.2.0] - 2026-12-15

### Added
- **Per-Module Folder Architecture (`sessionStorageMode: "module"` — new default):** Keep each subject's quizzes right inside its own module folder (`<subject>/quizzes/`), with sessions automatically written to `<subject>/sessions/` and grading prompts targeting `<subject>/reviews/` so subject-specific AI projects stay cleanly isolated.
- Central storage mode remains selectable under *Settings → MD Study Engine → Session & review location*.
- Smarter shared study folder auto-detection prioritizing folders containing `FORMAT.md` and `AGENTS.md`, plus explicit context-boundary guidance in `AGENTS.md`.

## [0.1.2] - 2026-12-15

### Changed
- Separated core onboarding files (`FORMAT.md`, `AGENTS.md`) from optional recommended extras in the Study Hub setup panel and adapted the grading prompt dynamically.

## [0.1.1] - 2026-12-15

### Added
- **Interactive Study Hub & Landing Page (`HubView`):** Opens automatically once on first plugin activation (and anytime via the graduation-cap ribbon icon). Explains the 3-step agent-first workflow, auto-detects existing study folders, provides 1-click onboarding (+ optional 3-question Quick Start Demo quiz) and AI agent quiz-creation prompts, and lists resumable sessions and vault quizzes grouped by folder.

## [0.1.0] - 2026-12-15

### Added
- Initial V1 release of **MD Study Engine** for Obsidian (desktop & mobile, zero Python/server/API keys).
- Vault-wide discovery of `exam: quiz` (and legacy `lernapp: quiz`) notes, strict quiz parser/validator with 1-click **Copy fix prompt for agent**, and byte-identical lossless session writer/parser.
- **Spoiler-free Quiz & In-Progress Session Cover** over raw Markdown notes (one click to edit raw Markdown).
- **Distraction-free `ExamView`:** Native Obsidian `MarkdownRenderer` (LaTeX, Mermaid, tables, code blocks, callouts, `[[Wikilinks]]`), strict spoiler protection while `in_progress`, deterministic MC shuffling & multi-select, free-text & own-words flashcards, countdown/overtime timer, question navigator, `Cmd/Ctrl+S` + `1–9` shortcuts, serialized Vault autosave, and read-only post-submit summary with visual MC diff and 1-click **Copy agent grading prompt**.
