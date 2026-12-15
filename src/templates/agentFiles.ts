/**
 * Embedded agent onboarding documents (FORMAT.md, AGENTS.md, error-types.md)
 * and deterministic clipboard prompt builders.
 */

import { type FormatError, formatErrorToString } from "../formats";

export interface StudyPaths {
  readonly studyFolder: string;
  readonly quizzesDir: string;
  readonly sessionsDir: string;
  readonly reviewsDir: string;
  readonly errorTypesFile: string;
  readonly formatFile: string;
  readonly agentsFile: string;
  readonly isLegacy: boolean;
}

export function joinVaultPath(...parts: string[]): string {
  return parts
    .map((p) => p.replace(/\\/g, "/").replace(/^\/+|\/+$/g, ""))
    .filter((p) => p.length > 0)
    .join("/");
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

  const errorTypesCanonical = joinVaultPath(studyFolder, "error-types.md");
  const errorTypesLegacy = joinVaultPath(studyFolder, "fehlertypen.md");
  const useLegacyErrorTypes = !exists(errorTypesCanonical) && exists(errorTypesLegacy);

  const isLegacy =
    useLegacySessions || useLegacyReviews || useLegacyQuizzes || useLegacyErrorTypes;

  return {
    studyFolder,
    quizzesDir: useLegacyQuizzes ? quizzesLegacy : quizzesCanonical,
    sessionsDir: useLegacySessions ? sessionsLegacy : sessionsCanonical,
    reviewsDir: useLegacyReviews ? reviewsLegacy : reviewsCanonical,
    errorTypesFile: useLegacyErrorTypes ? errorTypesLegacy : errorTypesCanonical,
    formatFile: joinVaultPath(studyFolder, "FORMAT.md"),
    agentsFile: joinVaultPath(studyFolder, "AGENTS.md"),
    isLegacy,
  };
}

/** Build a ready-to-paste grading prompt tailored to the vault's resolved paths. */
export function buildGradingPrompt(
  sessionId: string,
  sessionFilePath: string,
  paths: StudyPaths,
): string {
  const reviewPath = joinVaultPath(paths.reviewsDir, `${sessionId}.md`);
  return [
    `Read \`${sessionFilePath}\`, \`${paths.errorTypesFile}\`, and \`${paths.formatFile}\`.`,
    "Grade every `type: free` response and every answered `type: card` response strictly against its `### Reference Solution` and `### Grading Rubric` (exam standard: deduct points if key justifications, mechanisms, or references are missing; MC answers are already auto-graded, though you may add error types and brief feedback for wrong MC answers).",
    `Assign only error-type slugs from \`${paths.errorTypesFile}\`; list any proposed new error types under \`## Suggested Error Types\`.`,
    "Under `## Recommendations`, provide 2–5 concrete next study steps with topic tags in trailing backticks (e.g. `` `tls` `csrf` ``).",
    `Write the completed review in exact \`exam: review\` (\`format: 1\`) syntax to \`${reviewPath}\`.`,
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
    "Preserve all existing question content and IDs (unless an ID is invalid or duplicated), and make sure every `###` subsection name and question property matches the specification.",
  ].join("\n");
}

export const STARTER_ERROR_TYPES_MD = `---
exam: error_types
format: 1
---

# Error Types

## References & Citations
- missing-reference: Required source, standard, or rule omitted
- imprecise-reference: General source named, but specific section or detail is missing or wrong
- wrong-reference: Incorrect rule, concept, or specification cited

## Structure & Logic
- missing-step: A required step in the analysis or workflow is missing
- wrong-order: Steps or arguments presented out of logical sequence
- missing-conclusion: No clear conclusion or final answer stated

## Content & Reasoning
- missing-application: Rule or concept stated, but not applied to the given scenario
- shallow-analysis: Trade-off or evaluation lacks concrete supporting arguments
- missing-justification: Claim made without explanation or "because" reasoning
- wrong-terminology: Technical term misused or confused with another
- missed-fact: Important detail from the prompt ignored

## Math & Method
- wrong-formula: Incorrect formula or method chosen
- calculation-error: Right approach, but arithmetic or unit mistake

## Completeness
- incomplete-answer: Part of the question left unanswered
`;

export const FORMAT_MD_CONTENT = `# MD Study Engine – File Format Specification

This document is the authoritative contract for **Obsidian**, **AI coding agents**, and the **MD Study Engine plugin**.
All files use UTF-8 encoding with \`\\n\` (LF) line endings.

**Write ownership:** You / your AI agent write into \`quizzes/\` and \`reviews/\` (plus optional edits to \`error-types.md\`). The Obsidian plugin only writes into \`sessions/\`.

---

## 1. Question Types & Exam Behavior

| Type | Best For | During Exam | After Submission |
|---|---|---|---|
| \`mc\` | Facts, comparisons, single or multiple choice | Options shuffled per session (unless \`shuffle: no\`); multi-select shows "Multiple answers correct"; optional "Guessed / unsure" toggle | Auto-graded (exact match required), reveals correct options + \`### Explanation\` |
| \`free\` | Case analysis, derivations, structured explanations | Free-text box (\`points\` required), solution hidden | Your answer + \`### Reference Solution\` + \`### Grading Rubric\` -> AI agent grades |
| \`card\` | Flashcard prompts ("Define …", "Explain …") | Short-answer box **in your own words** (default \`1 pt\`), solution hidden | Your wording + \`### Reference Solution\` -> AI agent grades directly |

**Spoiler protection:** \`### Solution\`, \`### Rubric\`, \`### Explanation\`, \`reference\`, and MC answer keys are **never** rendered while \`status: in_progress\`.

---

## 2. Quiz Format (\`quizzes/<subject>/<quiz_id>.md\`)

### Rules
- **Frontmatter (required):** \`exam: quiz\`, \`format: 1\`, \`quiz_id\` (\`a-z0-9-\`, globally unique), \`title\`. Optional: \`tags: [...]\`, \`time_min: <int>\`, \`source\`. Unknown frontmatter keys are rejected.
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

## 3. Review Format (\`reviews/<session_id>.md\`)

### Rules
- **Filename:** identical to the session file in \`sessions/\`.
- **Frontmatter (required):** \`exam: review\`, \`format: 1\`, \`session_id\`, \`date\` (\`YYYY-MM-DD\`). Optional: \`reviewed_by: Claude\`.
- **Sections:**
  - \`## Overall\` (optional): optional \`- points: x / y\` + brief overall assessment.
  - \`## <answer_id>\` (exact ID from the session file, e.g. \`2026-12-16_1803_web-sec-01#002\`):
    - \`- points: <number>\` (**required** for \`free\` and answered \`card\`, between \`0\` and \`max_points\`; optional and ignored for \`mc\`).
    - \`- error_types: slug-a, slug-b\` (optional; **only** slugs from \`error-types.md\`).
    - \`### Feedback\`: concise, actionable feedback in Markdown.
  - \`## Recommendations\` (recommended when errors occur): numbered list of concrete next study steps; optional trailing tags in backticks (\`\` \`csrf\` \`auth\` \`\`).
  - \`## Question Corrections\` (optional): \`- <question_id>: <note>\`.
  - \`## Suggested Error Types\` (optional): \`- <slug>: <description>\` (suggestions only; do not modify \`error-types.md\` without asking).

---

## 4. Backward Compatibility

For existing vaults created with earlier versions, MD Study Engine transparently reads legacy German frontmatter keys (\`lernapp: quiz|sitzung|bewertung|fehlertypen\`), section names (\`### Frage\`, \`### Lösung\`, \`### Bewertung\`, \`### Erklärung\`), and folder layouts (\`quizze/\`, \`sitzungen/\`, \`bewertungen/\`, \`fehlertypen.md\`).
`;

export const OBSIDIAN_AGENTS_MD_CONTENT = `# AGENTS.md — AI Study Workflow for MD Study Engine (Obsidian)

This folder is used together with the **MD Study Engine** Obsidian plugin.
Plain Markdown files are the single source of truth — no database, no lock-in.

## Ownership Boundaries (Prevent Sync Conflicts)
- **AI Agent writes ONLY:** \`quizzes/**/*.md\` and \`reviews/<session_id>.md\` (and \`error-types.md\` only when the student explicitly asks).
- **Obsidian Plugin writes ONLY:** \`sessions/<session_id>.md\`.
- **Never edit** an existing file in \`sessions/\`.

## Creating a New Mock Exam / Quiz
1. Read \`FORMAT.md\` in this folder first.
2. Choose a globally unique \`quiz_id\` and per-question \`question_id\` (\`a-z0-9-\`), e.g. \`security-01-001\`.
3. Create a balanced mix of \`mc\` (single & multi-select), \`free\` (with explicit \`points\` and \`### Rubric\`), and \`card\` (answered in the student's own words) questions grounded in the student's lecture notes.
4. Save to \`quizzes/<subject>/<quiz_id>.md\` (any note in the vault with \`exam: quiz\` frontmatter is discovered automatically by the plugin).
5. Double-check every \`###\` subsection heading (\`Question\`, \`Options\`, \`Solution\`, \`Rubric\`, \`Explanation\`) and frontmatter field against \`FORMAT.md\`.

## Grading a Submitted Session
1. Read \`sessions/<session_id>.md\`, \`error-types.md\`, and \`FORMAT.md\`.
2. Grade every \`free\` answer and every answered \`card\` answer strictly against its \`### Reference Solution\` and \`### Grading Rubric\`.
3. MC answers are already auto-graded by the plugin; you may still attach error types and brief explanations to wrong MC answers.
4. Use **only** error-type slugs from \`error-types.md\`. Propose new ones under \`## Suggested Error Types\`.
5. Include 2–5 concrete next study steps under \`## Recommendations\` with trailing backtick tags (e.g. \`\` \`tls\` \`pki\` \`\`).
6. Write the review to \`reviews/<session_id>.md\` (exact same filename as the session).

## Generating Targeted Follow-Up Practice
1. Read recent files in \`reviews/\` and \`sessions/\` along with \`FORMAT.md\`.
2. Identify recurring \`error_types\`, weak tags, missed questions, and open recommendations.
3. Generate a targeted drill quiz under \`quizzes/<subject>/targeted-<date>.md\`.
`;
