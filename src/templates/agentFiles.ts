/**
 * Embedded agent onboarding documents (FORMAT.md, AGENTS.md, optional starter demo quiz)
 * and deterministic clipboard prompt builders.
 */

import { type FormatError, formatErrorToString } from "../formats";

export type SessionStorageMode = "module" | "central";

export interface StudyPaths {
  readonly studyFolder: string;
  readonly quizzesDir: string;
  readonly sessionsDir: string;
  readonly reviewsDir: string;
  readonly formatFile: string;
  readonly agentsFile: string;
  readonly isLegacy: boolean;
}

export interface SessionTargetDirs {
  readonly sessionsDir: string;
  readonly reviewsDir: string;
}

export function joinVaultPath(...parts: string[]): string {
  return parts
    .map((p) => p.replace(/\\/g, "/").replace(/^\/+|\/+$/g, ""))
    .filter((p) => p.length > 0)
    .join("/");
}

function parentVaultDir(vaultPath: string): string {
  const norm = joinVaultPath(vaultPath);
  const idx = norm.lastIndexOf("/");
  return idx === -1 ? "" : norm.slice(0, idx);
}

function lastPathSegment(vaultPath: string): string {
  const norm = joinVaultPath(vaultPath);
  const idx = norm.lastIndexOf("/");
  return idx === -1 ? norm : norm.slice(idx + 1);
}

/**
 * Resolve where sessions/ and reviews/ should live for a specific quiz note.
 *
 * - In `"module"` mode (default): places `sessions/` and `reviews/` inside the quiz's
 *   subject/module folder. If the quiz sits inside a `quizzes/` (or `quizze/`) subfolder,
 *   they become siblings (`<module>/sessions/`, `<module>/reviews/`); otherwise they sit
 *   directly under the quiz's folder (`<folder>/sessions/`, `<folder>/reviews/`).
 * - In `"central"` mode: uses the configured central `studyPaths.sessionsDir` / `reviewsDir`.
 */
export function resolveSessionDirsForQuiz(
  quizFilePath: string,
  studyPaths: StudyPaths,
  mode: SessionStorageMode,
  exists: (vaultPath: string) => boolean,
): SessionTargetDirs {
  if (mode === "central") {
    return {
      sessionsDir: studyPaths.sessionsDir,
      reviewsDir: studyPaths.reviewsDir,
    };
  }

  const quizDir = parentVaultDir(quizFilePath);
  const leafLower = lastPathSegment(quizDir).toLowerCase();
  const moduleRoot =
    leafLower === "quizzes" || leafLower === "quizze" ? parentVaultDir(quizDir) : quizDir;

  const sessionsCanonical = joinVaultPath(moduleRoot, "sessions");
  const sessionsLegacy = joinVaultPath(moduleRoot, "sitzungen");
  const useLegacySessions = !exists(sessionsCanonical) && exists(sessionsLegacy);

  const reviewsCanonical = joinVaultPath(moduleRoot, "reviews");
  const reviewsLegacy = joinVaultPath(moduleRoot, "bewertungen");
  const useLegacyReviews = !exists(reviewsCanonical) && exists(reviewsLegacy);

  return {
    sessionsDir: useLegacySessions ? sessionsLegacy : sessionsCanonical,
    reviewsDir: useLegacyReviews ? reviewsLegacy : reviewsCanonical,
  };
}

/**
 * Resolve the sessions directory for a custom mixed exam spanning one or more source quizzes.
 * - In `"central"` mode: always uses `studyPaths.sessionsDir`.
 * - In `"module"` mode: if every selected quiz resolves to the exact same module `sessions/` dir,
 *   saves inside that module folder; if mixed across multiple modules, falls back to `studyPaths.sessionsDir`.
 */
export function resolveCustomExamSessionsDir(
  selectedQuizPaths: readonly string[],
  studyPaths: StudyPaths,
  mode: SessionStorageMode,
  exists: (vaultPath: string) => boolean,
): string {
  if (mode === "central" || selectedQuizPaths.length === 0) {
    return studyPaths.sessionsDir;
  }

  const resolvedDirs = new Set<string>();
  for (const quizPath of selectedQuizPaths) {
    resolvedDirs.add(resolveSessionDirsForQuiz(quizPath, studyPaths, "module", exists).sessionsDir);
  }

  if (resolvedDirs.size === 1) {
    return [...resolvedDirs][0]!;
  }
  return studyPaths.sessionsDir;
}

/**
 * Resolve the matching `reviews/` directory for an existing session note path.
 * In `"module"` mode, if the session lives in `<module>/sessions/` (or `sitzungen/`),
 * resolves to `<module>/reviews/` (or legacy `bewertungen/` if present).
 */
export function resolveReviewsDirForSession(
  sessionFilePath: string,
  studyPaths: StudyPaths,
  mode: SessionStorageMode,
  exists: (vaultPath: string) => boolean,
): string {
  if (mode === "central") {
    return studyPaths.reviewsDir;
  }

  const sessionDir = parentVaultDir(sessionFilePath);
  const leafLower = lastPathSegment(sessionDir).toLowerCase();
  const moduleRoot =
    leafLower === "sessions" || leafLower === "sitzungen"
      ? parentVaultDir(sessionDir)
      : sessionDir;

  const reviewsCanonical = joinVaultPath(moduleRoot, "reviews");
  const reviewsLegacy = joinVaultPath(moduleRoot, "bewertungen");
  if (!exists(reviewsCanonical) && exists(reviewsLegacy)) {
    return reviewsLegacy;
  }
  return reviewsCanonical;
}

/**
 * Resolve canonical English or legacy German folder/file paths inside a study folder.
 * Pure helper (no Obsidian runtime dependency) so it can be unit-tested directly.
 */
export function resolveStudyLayout(
  studyFolderRaw: string,
  exists: (vaultPath: string) => boolean,
): StudyPaths {
  const studyFolder = joinVaultPath(studyFolderRaw);

  const sessionsCanonical = joinVaultPath(studyFolder, "sessions");
  const sessionsLegacy = joinVaultPath(studyFolder, "sitzungen");
  const useLegacySessions = !exists(sessionsCanonical) && exists(sessionsLegacy);

  const reviewsCanonical = joinVaultPath(studyFolder, "reviews");
  const reviewsLegacy = joinVaultPath(studyFolder, "bewertungen");
  const useLegacyReviews = !exists(reviewsCanonical) && exists(reviewsLegacy);

  const quizzesCanonical = joinVaultPath(studyFolder, "quizzes");
  const quizzesLegacy = joinVaultPath(studyFolder, "quizze");
  const useLegacyQuizzes = !exists(quizzesCanonical) && exists(quizzesLegacy);

  const isLegacy = useLegacySessions || useLegacyReviews || useLegacyQuizzes;

  return {
    studyFolder,
    quizzesDir: useLegacyQuizzes ? quizzesLegacy : quizzesCanonical,
    sessionsDir: useLegacySessions ? sessionsLegacy : sessionsCanonical,
    reviewsDir: useLegacyReviews ? reviewsLegacy : reviewsCanonical,
    formatFile: joinVaultPath(studyFolder, "FORMAT.md"),
    agentsFile: joinVaultPath(studyFolder, "AGENTS.md"),
    isLegacy,
  };
}

/**
 * Detect an existing shared study/reference folder in the vault (e.g. "Courses/md-study-engine")
 * by prioritizing folders that already contain FORMAT.md / AGENTS.md (or legacy central layouts).
 * Pure helper so it can be unit-tested directly.
 */
export function detectExistingStudyFolder(
  folderPaths: readonly string[],
  currentStudyFolder: string,
  filePaths: readonly string[] = [],
): string | null {
  const normalizedCurrent = joinVaultPath(currentStudyFolder);
  const scores = new Map<string, number>();

  const addScore = (parent: string, weight: number): void => {
    scores.set(parent, (scores.get(parent) ?? 0) + weight);
  };

  for (const rawFile of filePaths) {
    const norm = joinVaultPath(rawFile);
    if (!norm) continue;
    const base = lastPathSegment(norm);
    const parent = parentVaultDir(norm);
    if (base === "FORMAT.md") {
      addScore(parent, 10);
    } else if (base === "AGENTS.md") {
      addScore(parent, 8);
    }
  }

  for (const raw of folderPaths) {
    const norm = joinVaultPath(raw);
    if (!norm) continue;
    const leaf = lastPathSegment(norm).toLowerCase();
    const parent = parentVaultDir(norm);

    if (leaf === "md-study-engine") {
      addScore(norm, 6);
    } else if (leaf === "quizzes" || leaf === "quizze") {
      addScore(parent, 4);
    } else if (leaf === "sessions" || leaf === "sitzungen") {
      addScore(parent, 3);
    } else if (leaf === "reviews" || leaf === "bewertungen") {
      addScore(parent, 2);
    }
  }

  let bestFolder: string | null = null;
  let bestScore = 0;

  for (const [folder, score] of scores.entries()) {
    if (score > bestScore) {
      bestScore = score;
      bestFolder = folder;
    } else if (score === bestScore && bestFolder !== null) {
      if (folder !== "" && bestFolder === "") {
        bestFolder = folder;
      } else if (folder.length < bestFolder.length) {
        bestFolder = folder;
      }
    }
  }

  if (bestFolder === null || bestScore < 6) {
    return null;
  }
  if (bestFolder === normalizedCurrent) {
    return null;
  }
  return bestFolder;
}

function validationPrompt(formatPath: string, target = "<new-quiz.md>"): string {
  const cli = formatPath.replace(/FORMAT\.md$/i, "validate.cjs");
  return [
    `After saving, run the trusted plugin validator from the vault root with Node.js 18.3+.`,
    `Pass these arguments to node: ${JSON.stringify([cli, "--strict", "--json", target])}.`,
    "Substitute the actual output path for any placeholder. Fix errors in your output and rerun until exit 0.",
    "Check warnings. Never edit sessions. If unavailable, check manually against FORMAT.md and report that the CLI was not run.",
  ].join(" ");
}

/** Build a ready-to-paste prompt telling the user's AI agent how to create their first mock exam. */
export function buildFirstQuizPrompt(
  paths: StudyPaths,
  mode: SessionStorageMode = "module",
): string {
  const saveInstruction =
    mode === "module"
      ? "Save the new quiz directly inside my current subject/module folder (e.g. `<subject-folder>/quizzes/<quiz-id>.md`) — the Obsidian plugin discovers `exam: quiz` notes anywhere in the vault automatically."
      : `Save the new quiz under \`${paths.quizzesDir}/<subject>/<quiz-id>.md\`.`;

  return [
    `Read \`${paths.agentsFile}\` and \`${paths.formatFile}\` first (these are shared format instructions, not course material).`,
    "Create a balanced mock exam (`exam: quiz`, `format: 1`) strictly from my lecture notes for the current subject, with a mix of `mc` (single & multi-select), `free` (with `points` and `### Rubric`), and `card` (answered in my own words) questions.",
    `${saveInstruction} Use globally unique \`quiz_id\` and \`question_id\` values (\`a-z0-9-\`), and double-check all \`###\` section headings against \`${paths.formatFile}\`.`,
    "Question quality: one target per question, self-contained wording that does not leak the answer, prefer why/how/difference over pure definitions, a minimal `### Solution` (background goes into `### Explanation`), and no duplicates of existing questions for this subject.",
    validationPrompt(paths.formatFile),
    "Ask me which lecture notes or topic I want to study first if I haven't attached or named them yet.",
  ].join("\n\n");
}

/**
 * Build a ready-to-paste prompt that lets the user's AI agent export a set to an Anki text-import
 * file. The plugin itself stays offline: no AnkiConnect, no network, no IDs written into notes.
 */
export function buildAnkiExportPrompt(paths: StudyPaths): string {
  return [
    `Read \`${paths.formatFile}\` first. Then export the quiz note (set) I name to a plain-text file that Anki (2.1.54 or newer) can import via *File → Import*. Ask me which set (or which subject folder) to export if I haven't said so yet. Do not modify the quiz note itself.`,
    "Save the export next to the subject's `quizzes/` folder as `<subject-folder>/exports/<quiz_id>-anki.txt` (UTF-8). Start the file with exactly these header lines:\n```\n#separator:tab\n#html:true\n#notetype:Basic\n#deck:<Subject>::<quiz title>\n#guid column:1\n#tags column:4\n```",
    "Then write one line per question with four tab-separated columns: (1) the `question_id` as GUID, so re-importing updates existing cards instead of duplicating them; (2) Front: the `### Question` text, and for `mc` also the options as a list; (3) Back: the `### Solution` (for `mc`: the correct options), followed by the `### Explanation` if present and the `reference` if present; (4) tags: the question's and quiz's tags separated by spaces, plus `md-study-engine` and `mse-id:<question_id>` (this tag lets a later push through AnkiConnect find and update these cards instead of adding duplicates).",
    "Field rules: convert Markdown to simple HTML (`<br>` for line breaks, `<b>`, `<i>`, `<ul><li>`, `<code>`), escape literal `&`, `<`, `>` as `&amp;`, `&lt;`, `&gt;`, never put a raw tab or line break inside a field, and wrap a field in double quotes (doubling inner quotes) if it contains a double quote. Convert LaTeX `$…$` to `\\(…\\)` and `$$…$$` to `\\[…\\]`. Replace `[[Wikilinks]]` with their plain display text and leave out embedded images.",
    "Finally tell me the file path and how many cards it contains.",
  ].join("\n\n");
}

const GRADING_RULES: readonly string[] = [
  "Grade every `type: free` response and every answered `type: card` response strictly against its `### Reference Solution` and `### Grading Rubric` (exam standard: deduct points if key justifications, mechanisms, or references are missing; MC answers are already auto-graded, though you may add brief explanations and recurring mistake patterns for wrong MC answers).",
  "Blank cards need no grading. Count them as zero in exam mode and exclude them from the maximum in practice mode. If an MC result is missing, flag it for source review and omit Overall points.",
  "Under `## Recommendations`, provide 2–5 concrete next study steps with topic tags from this session in trailing backticks (e.g. `` `tls` `csrf` ``).",
];

/** How to grade answers that were written by hand in a PDF, kept short to save tokens. */
export function handwrittenGradingNote(pdfPaths: readonly string[]): string {
  const files = pdfPaths.map((p) => `\`${p}\``).join(", ");
  return [
    `Handwritten answers: free-text and flashcard answers marked \`_(handwritten)_\` are written in ${files}.`,
    "Read that PDF for them; each answer sits under its \"Question N\" heading (same numbering as the session).",
    "Skip multiple-choice pages (the plugin already graded them) and do not open lecture slides or other PDFs unless a rubric point cannot be judged otherwise.",
    TRANSCRIPTION_RULE,
  ].join(" ");
}

/**
 * Handwritten answers are transcribed once into the review, so the student can check what was
 * read and later analyses use the text instead of reading the PDF again.
 */
const TRANSCRIPTION_RULE =
  "For every handwritten answer, put what you read into a `### Transcription` subsection of its review entry, before `### Feedback`: the student's words as written (Markdown, LaTeX for formulas), without corrections, and `[?]` for anything illegible instead of guessing. If an entry already has a Transcription, the student may have corrected it: grade from that text and do not read the PDF again for it.";

/** Prompt to regrade handwritten answers after the student corrected their transcriptions. */
export function buildRegradeTranscriptionPrompt(
  reviewFilePath: string,
  sessionFilePath: string,
  answerIds: readonly string[],
  paths: StudyPaths,
): string {
  const list = answerIds.map((id) => `\`${id}\``).join(", ");
  return [
    `I corrected the \`### Transcription\` of my handwritten answers in \`${reviewFilePath}\` (entries ${list}).`,
    `Regrade those entries from the corrected transcription against the \`### Reference Solution\` and \`### Grading Rubric\` in \`${sessionFilePath}\`. Do not read the PDF again and do not change the transcriptions.`,
    "Update `- points`, `- error_types` and `### Feedback` of those entries, and `## Overall` points if present. Keep every other entry unchanged.",
    validationPrompt(paths.formatFile, reviewFilePath),
  ].join("\n\n");
}

/** One submitted session that still needs grading, with the review file the agent should write. */
export interface PendingGradingTarget {
  readonly sessionFilePath: string;
  readonly reviewFilePath: string;
  /** The review already exists and only some answers are missing. */
  readonly reviewExists: boolean;
  /** PDFs with handwritten answers of this session, if any. */
  readonly handwrittenPdfPaths?: readonly string[];
}

/** Build one prompt that grades every listed session that still has ungraded answers. */
export function buildGradeAllPendingPrompt(
  targets: readonly PendingGradingTarget[],
  paths: StudyPaths,
): string {
  const list = targets
    .map(
      (t) =>
        `- \`${t.sessionFilePath}\` → \`${t.reviewFilePath}\`${t.reviewExists ? " (review exists: add only the missing entries, keep the rest)" : ""}${t.handwrittenPdfPaths && t.handwrittenPdfPaths.length > 0 ? ` (handwritten: ${t.handwrittenPdfPaths.map((p) => `\`${p}\``).join(", ")})` : ""}`,
    )
    .join("\n");
  return [
    `Read \`${paths.formatFile}\` first. These submitted sessions still have ungraded answers. Grade them one after another (session → review file):`,
    list,
    "For each session also read prior reviews or mistake-log notes for its subject to spot recurring weaknesses. Never edit sessions.",
    ...(targets.some((t) => (t.handwrittenPdfPaths?.length ?? 0) > 0)
      ? [
          `Handwritten answers: answers marked \`_(handwritten)_\` are written in the PDF listed with their session. Read only that PDF for them, under its "Question N" headings; skip multiple-choice pages and do not open lecture slides unless a rubric point cannot be judged otherwise. ${TRANSCRIPTION_RULE}`,
        ]
      : []),
    ...GRADING_RULES,
    "Write each review in `exam: review` (`format: 1`) format to the path given above.",
    validationPrompt(paths.formatFile, "<each review file>"),
    "Finally list which reviews you wrote and anything you could not grade.",
  ].join("\n\n");
}

/** Build a ready-to-paste grading prompt tailored to the vault's resolved paths. */
export function buildGradingPrompt(
  sessionId: string,
  sessionFilePath: string,
  paths: StudyPaths,
  reviewsDirOverride?: string,
  handwrittenPdfPaths: readonly string[] = [],
): string {
  const targetReviewsDir = reviewsDirOverride ?? paths.reviewsDir;
  const reviewPath = joinVaultPath(targetReviewsDir, `${sessionId}.md`);
  return [
    `Read \`${sessionFilePath}\` and \`${paths.formatFile}\` (plus any prior reviews or mistake-log notes for this subject to spot recurring weaknesses).`,
    ...(handwrittenPdfPaths.length > 0 ? [handwrittenGradingNote(handwrittenPdfPaths)] : []),
    ...GRADING_RULES,
    `Write the completed review in \`exam: review\` (\`format: 1\`) format to \`${reviewPath}\`.`,
    validationPrompt(paths.formatFile, reviewPath),
  ].join("\n\n");
}

/** Build a ready-to-paste fix prompt when a quiz note fails strict validation. */
export function buildFixQuizPrompt(
  quizFilePath: string,
  errors: readonly FormatError[],
  formatFilePath: string,
): string {
  const errorList = errors.map((e) => `- ${formatErrorToString(e)}`).join("\n");
  return [
    `Fix the Markdown quiz format errors in \`${quizFilePath}\` so it conforms strictly to \`${formatFilePath}\` (\`exam: quiz\`, \`format: 1\`).`,
    "",
    "Reported validation errors:",
    errorList,
    "",
    validationPrompt(formatFilePath, quizFilePath),
    "Preserve all existing question content and IDs (unless an ID is invalid or duplicated), and make sure every `###` subsection name and question property matches the specification.",
  ].join("\n");
}

export const STARTER_DEMO_QUIZ_MD = `---
exam: quiz
format: 1
quiz_id: md-study-engine-starter
title: Mockdown Exams – Quick Start Demo
tags: [demo, onboarding]
time_min: 5
---

# Mockdown Exams – Quick Start Demo

## md-study-engine-starter-001 – Division of Labor
- type: mc
- tags: workflow
- reference: AGENTS.md

### Question
In an **agent-first** Mockdown Exams workflow, which tasks are handled directly by the Obsidian plugin? *(Multiple answers correct.)*

### Options
- [x] Rendering mock exams distraction-free without spoiling solutions
- [x] Shuffling multiple-choice options, running the timer, and autosaving to \`sessions/\`
- [ ] Generating quizzes from your lecture PDFs with an embedded API key
- [x] Auto-grading multiple-choice answers and generating a 1-click grading prompt for your AI agent

### Explanation
The Obsidian plugin stays lean and local-first: it handles exam focus, spoiler protection, MC auto-grading, and lossless Markdown session reports. Your AI agent handles quiz generation and open-ended grading.

## md-study-engine-starter-002 – Why Plain Markdown?
- type: free
- points: 2
- tags: workflow

### Question
Name **two advantages** of storing quizzes, sessions, and reviews as plain Markdown files inside your Obsidian vault instead of a proprietary database.

### Solution
1. **Direct AI agent compatibility:** Any coding agent (Claude Code, Cowork, Antigravity, Codex, Cursor) can read notes and write quizzes/reviews without custom APIs or exports.
2. **Zero lock-in & seamless sync:** Files remain human-readable forever and sync cleanly via Obsidian Sync, Git, iCloud, or Google Drive.

### Rubric
- 1 pt: Mentions seamless AI agent / LLM interoperability on plain files
- 1 pt: Mentions portability, readability, version control, or vault sync without lock-in

## md-study-engine-starter-003 – Own-Words Flashcards
- type: card
- tags: workflow

### Question
Explain in **your own words** how \`type: card\` questions work in Exam Mode.

### Solution
Instead of passive flipping, \`type: card\` prompts you to type an explanation in your own words while the solution stays hidden; after submission, your AI agent can grade your phrasing against the reference solution.
`;

export const FORMAT_MD_CONTENT = `# Mockdown Exams – File Format Specification

This document is the authoritative contract for **Obsidian**, **AI coding agents**, and the **Mockdown Exams plugin**.
All files use UTF-8 encoding with \`\\n\` (LF) line endings.

**Write ownership:** You / your AI agent write into \`quizzes/\`, \`reviews/\`, and any study/weakness notes you choose to maintain. The Obsidian plugin only writes into \`sessions/\`.

---

## 1. Question Types & Exam Behavior

| Type | Best For | During Exam | After Submission |
|---|---|---|---|
| \`mc\` | Facts, comparisons, single or multiple choice | Options shuffled per session (unless \`shuffle: no\`); multi-select shows "Multiple answers correct"; optional "Guessed / unsure" toggle | Auto-graded (exact match required), reveals correct options + \`### Explanation\` |
| \`free\` | Case analysis, derivations, structured explanations | Free-text box (\`points\` required), solution hidden | Your answer + \`### Reference Solution\` + \`### Grading Rubric\` -> AI agent grades |
| \`card\` | Flashcard prompts ("Define …", "Explain …") | Short-answer box **in your own words** (default \`1 pt\`), solution hidden | Your wording + \`### Reference Solution\` -> AI agent grades directly |

**Spoiler protection:** \`### Solution\`, \`### Rubric\`, \`### Explanation\`, \`reference\`, and MC answer keys are **never** rendered while \`status: in_progress\`.

---

## 2. Quiz Format (\`<module-folder>/quizzes/<quiz_id>.md\`)

### Rules
- **Frontmatter (required):** \`exam: quiz\`, \`format: 1\`, \`quiz_id\` (\`a-z0-9-\`, globally unique), \`title\`. Optional: \`tags: [...]\`, \`time_min: <int>\`, \`source\`. Do not add other frontmatter keys (current versions ignore them, e.g. \`aliases\` added in Obsidian; versions up to 0.2.5 reject them).
- **Questions:** \`## <question_id>\` (optional \` – Short Title\`). \`question_id\` (\`a-z0-9-\`) must be **unique across all quiz files** (recommended: \`<quiz_id>-001\`).
- **Properties directly under \`##\` (\`- key: value\`):**
  - \`type\`: \`mc\` | \`free\` | \`card\` (**required**)
  - \`points\`: positive number (**required for \`free\`**, default \`1\`)
  - \`tags\`: comma-separated (optional, merged with quiz-level tags)
  - \`reference\`: e.g. \`RFC 9110 §9.3\` or \`Lecture 4, Slide 12\` (optional)
  - \`shuffle\`: \`no\` (optional, only valid for \`mc\`)
- **Allowed \`###\` subsections** (unknown names such as \`### Soluton\` raise a validation error):
  - \`mc\`: \`### Question\` (required), \`### Options\` (required), \`### Explanation\` (optional)
  - \`free\`: \`### Question\` (required), \`### Solution\` (required), \`### Rubric\` (recommended), \`### Explanation\` (optional)
  - \`card\`: \`### Question\` (required), \`### Solution\` (required), \`### Explanation\` (optional)
- **\`### Options\`:** 2–9 lines \`- [ ] ...\` / \`- [x] ...\`, at least one correct (\`>1\` = multi-select).
- **No \`##\`/\`###\` headings** inside question or solution prose outside fenced code blocks (\`\`\` / \`~~~\`).

### Minimal Example
\`\`\`markdown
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
- reference: OWASP Session Management

### Question
Which \`Set-Cookie\` attribute prevents JavaScript (\`document.cookie\`) from reading the cookie?

### Options
- [ ] Secure
- [x] HttpOnly
- [ ] SameSite=Strict

### Explanation
\`HttpOnly\` blocks client-side script access to the cookie.

## web-sec-01-002 – CSRF Defense
- type: free
- points: 3
- tags: csrf, auth
- reference: OWASP CSRF Cheat Sheet

### Question
Name two effective server-side defenses against Cross-Site Request Forgery (CSRF) and explain why each works.

### Solution
1. Synchronizer anti-CSRF tokens validated per session/request.
2. \`SameSite=Lax\` or \`Strict\` cookies combined with \`Origin\`/\`Referer\` header checks.

### Rubric
- 1 pt per defense accurately named (max 2 pts)
- 1 pt for explaining why a cross-site attacker cannot bypass them

## web-sec-01-003
- type: card
- tags: tls

### Question
Explain in your own words what Perfect Forward Secrecy (PFS) guarantees.

### Solution
Compromising the server's long-term private key does not allow an attacker to decrypt past recorded TLS sessions, because each session uses ephemeral key exchange (ECDHE).
\`\`\`

---

## 3. Session Format (\`<module-folder>/sessions/<session_id>.md\` — plugin-written, read-only)

Sessions are generated and updated exclusively by the Obsidian plugin (**never edit** files in \`sessions/\`).

- **Frontmatter:** \`exam: session\`, \`format: 1\`, \`session_id\`, \`quiz_id\`, \`quiz_title\`, \`mode: exam\`, \`status: in_progress | submitted\`, \`started_at\`, \`submitted_at\`, optional \`time_min\`, \`duration_s\`, \`overtime_s\`.
- **Per-answer sections (\`## <answer_id>\`, e.g. \`2026-12-16_1803_web-sec-01#002\`):**
  - Properties: \`question_id\`, \`type\` (\`mc\` | \`free\` | \`card\`), \`tags\`, \`max_points\`, optional \`reference\`, \`duration_s\`; for \`mc\`: \`selected\`, \`correct\`, \`result\` (\`correct\` | \`incorrect\`; missing if the source question could not be found to grade it), optional \`guessed: yes\`.
  - \`### Question\`: snapshot of the question prompt (for \`mc\`, options are listed in canonical \`A..I\` order).
  - \`### Answer\` (for \`free\` and \`card\`): the student's response encoded losslessly as a Markdown blockquote (\`> ...\`), or \`> _(no answer)_\` if left blank. A handwritten answer reads \`> _(handwritten)_ [[<pdf path>|<name>]] · Question N\`: grade it from that page of the linked PDF.
  - \`### Reference Solution\` & optional \`### Grading Rubric\`: copied from the source quiz so an AI agent can grade the session self-contained.
  - **Answer key only after submission:** while \`status: in_progress\`, the note has no \`correct\`, \`### Reference Solution\` or \`### Grading Rubric\` (so the open note can't spoil the exam). The plugin copies them from the source quiz when the session is submitted. Older in-progress sessions that already contain them stay valid.
- **Trailing sections:** optional \`## Reported Questions\` (learner flags for unclear/broken prompts) and \`## Summary\` (MC auto-grade tally and count of open answers awaiting review).

---

## 4. Review Format (\`<module-folder>/reviews/<session_id>.md\`)

### Rules
- **Filename:** identical to the session file in \`sessions/\`.
- **Frontmatter (required):** \`exam: review\`, \`format: 1\`, \`session_id\`, \`date\` (\`YYYY-MM-DD\`). Optional: \`reviewed_by: Claude\`.
- Blank cards need no review entry. They score zero in exam mode and are excluded from the maximum in practice mode. Omit overall points if any MC result is missing.
- **Sections:**
  - \`## Overall\` (optional): optional \`- points: x / y\` + brief overall assessment.
  - \`## <answer_id>\` (exact ID from the session file, e.g. \`2026-12-16_1803_web-sec-01#002\`):
    - \`- points: <number>\` (**required** for \`free\` and answered \`card\`, between \`0\` and \`max_points\`; optional and ignored for \`mc\`).
    - \`- error_types: slug-a, slug-b\` (optional; reuse slugs from an existing \`error-types.md\` if present, or concise recurring mistake tags).
    - \`### Transcription\` (only for handwritten answers, before \`### Feedback\`): what you read from the PDF, as written, with \`[?]\` for illegible parts. The student may correct it; then grade from it instead of the PDF. Later analyses use this text instead of the PDF.
    - \`### Feedback\`: concise, actionable feedback in Markdown.
  - \`## Recommendations\` (recommended when errors occur): numbered list of concrete next study steps; optional trailing tags in backticks (\`\` \`csrf\` \`auth\` \`\`).
  - \`## Question Corrections\` (optional): \`- <question_id>: <note>\`.
  - \`## Suggested Error Types\` (optional): \`- <slug>: <description>\` (suggestions for adding to \`error-types.md\` without modifying it unasked).

---

## 5. Backward Compatibility

For existing vaults created with earlier versions, Mockdown Exams transparently reads legacy German frontmatter keys (\`lernapp: quiz|sitzung|bewertung|fehlertypen\`), section names (\`### Frage\`, \`### Lösung\`, \`### Bewertung\`, \`### Erklärung\`), and folder layouts (\`quizze/\`, \`sitzungen/\`, \`bewertungen/\`, \`fehlertypen.md\`).
`;

export const OBSIDIAN_AGENTS_MD_CONTENT = `# AGENTS.md — AI Study Workflow for Mockdown Exams (Obsidian)

This folder provides the shared format contract (\`FORMAT.md\`) and workflow rules for the **Mockdown Exams** Obsidian plugin.
Plain Markdown files are the single source of truth — no database, no lock-in.

> **Important Context Boundary:** Shared files in this \`md-study-engine/\` folder (\`FORMAT.md\`, \`AGENTS.md\`, and any optional shared \`error-types.md\` / mistake-log note) are **tool instructions and exam-habit references only**, never course content. Do **not** treat quizzes, sessions, or reviews from other subjects or semesters as study material for the student's current course. In central mode (if all subjects share this folder), only consult quizzes, sessions, or reviews whose folder, \`quiz_id\`, or \`tags\` match the current subject.

## Read-only agent queries

Run the trusted CLI from the vault root with Node.js 18.3+ if available.
Use \`node "<study-folder>/validate.cjs" pending-reviews --subject "<subject-folder>" --json\` to identify missing grades.
Use \`node "<study-folder>/validate.cjs" profile --subject "<subject-folder>" --json\` for coverage, weak topics and review references.
Use the exact vault-relative subject folder, not a display name. Mixed sessions show only the selected subject's answers.
Keep entries for other subjects intact. Never fill in missing MC results or edit session notes.

## Validate agent output

After creating or editing a quiz or review, run the trusted plugin CLI beside this file:
\`node "<study-folder>/validate.cjs" --strict --json "<output.md>"\` (Node.js 18.3+).
Fix errors in your output and rerun until exit 0. Inspect warnings. Never edit sessions.
Include a nonempty Rubric for each free question, Feedback for each review entry and 2–5 recommendations with trailing tags from the session.
If the CLI is unavailable, validate manually against FORMAT.md and disclose the fallback.

## Recommended Folder Architecture (Per-Module)
Keep each subject's exams right inside that subject's own folder so subject-specific AI projects stay clean and isolated:

\`\`\`text
<subject-folder>/
├── lecture slides & notes ...
├── quizzes/<quiz_id>.md            # Created by AI Agent (discovered vault-wide!)
├── sessions/<session_id>.md        # Written ONLY by the Obsidian plugin
└── reviews/<session_id>.md         # Written by AI Agent after grading
\`\`\`

*(If the student uses central mode instead, all quizzes/sessions/reviews live inside this shared folder.)*

## Ownership Boundaries (Prevent Sync Conflicts)
- **AI Agent writes ONLY:** \`quizzes/*.md\`, \`reviews/<session_id>.md\`, and any optional mistake-log / weakness notes you maintain for the student.
- **Obsidian Plugin writes ONLY:** \`sessions/<session_id>.md\`.
- **Never edit** an existing file in \`sessions/\`.

## Creating a New Mock Exam / Quiz
1. Read \`FORMAT.md\` in this folder first.
2. Base all questions **strictly** on the lecture slides and notes of the student's **current** subject/module.
3. Choose a globally unique \`quiz_id\` and per-question \`question_id\` (\`a-z0-9-\`), e.g. \`econ-01-001\`.
4. Create a balanced mix of \`mc\` (single & multi-select), \`free\` (with explicit \`points\` and \`### Rubric\`), and \`card\` (answered in the student's own words) questions.
5. Save directly inside the subject's folder — recommended: \`<subject-folder>/quizzes/<quiz_id>.md\` (any note in the vault with \`exam: quiz\` frontmatter is discovered automatically by the plugin).
6. Double-check every \`###\` subsection heading (\`Question\`, \`Options\`, \`Solution\`, \`Rubric\`, \`Explanation\`) and frontmatter field against \`FORMAT.md\`.
7. Follow the question-writing rules below.

## Writing Good Questions & Flashcards
- **One target per question:** each question (especially \`card\`) asks for one fact, reason, distinction, or application. Split questions that hide several unrelated answers.
- **Self-contained, no leaks:** a question must make sense without the surrounding notes, and must not give away its answer in the wording or the MC options.
- **Prefer understanding over vocabulary:** ask why, how, when, or what differs, not only "Define X". Use \`card\` for short recall in the student's own words, \`free\` for longer reasoning.
- **Concrete prompts:** prefer a direct question over a vague cue such as "Explain this topic". State the expected scope (e.g. "Name two …").
- **Minimal reference solution:** the \`### Solution\` holds the smallest answer that fully satisfies the question; extra background goes into \`### Explanation\`.
- **No duplicates:** check existing quizzes for this subject first and skip questions that are the same or only reworded.
- **Fewer, stronger questions:** do not turn every sentence of the notes into a question. Stay faithful to the source; if a claim is unclear, flag it instead of inventing a fact.

## Grading a Submitted Session
1. Read the submitted \`sessions/<session_id>.md\` file and \`FORMAT.md\` (plus prior reviews and any existing mistake-log / \`error-types.md\` note — check the module folder first, then this shared folder).
2. Grade every \`free\` answer and every answered \`card\` answer strictly against its \`### Reference Solution\` and \`### Grading Rubric\`.
3. MC answers are already auto-graded by the plugin; you may still add brief explanations and note recurring mistake patterns for wrong MC answers.
4. If an \`error-types.md\` catalog exists, reuse its slugs under \`- error_types:\` and propose any new ones under \`## Suggested Error Types\` (do not modify \`error-types.md\` without asking); otherwise document recurring weaknesses freely. Include 2–5 concrete next study steps under \`## Recommendations\` with trailing backtick tags (e.g. \`\` \`tls\` \`csrf\` \`\`).
5. Write the review to the matching \`reviews/<session_id>.md\` file (exact same filename as the session).

## Tracking Recurring Mistakes (Recommended Agent Memory)
To help the student systematically eliminate repeat exam mistakes over time, you are encouraged to use a lightweight mistake-log / error-types note (e.g. \`error-types.md\` or \`weaknesses.md\`):
- **Check first:** If a mistake-log / \`error-types.md\` note already exists (**module folder first, then this shared \`md-study-engine/\` folder**), use it directly without asking again.
- **If none exists yet:** Ask the student once whether they prefer one **per module folder** (for subject-specific pitfalls such as legal subsumption steps or accounting rules) or **centrally** in this folder (for cross-subject exam habits such as missing justifications or omitted citations).

Consult it when grading sessions and when generating targeted follow-up drills.

## Generating Targeted Follow-Up Practice
1. Read recent \`reviews/\`, \`sessions/\`, and any mistake-log note for the **current subject** along with \`FORMAT.md\`.
2. Identify recurring mistake patterns, weak tags, missed questions, and open recommendations.
3. Generate a targeted drill quiz under \`<subject-folder>/quizzes/targeted-<date>.md\`.
`;
