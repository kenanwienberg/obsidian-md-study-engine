# Mockdown Exams – File Format Reference (`format: 1`)

Authoritative syntax reference for `exam: quiz`, `exam: session`, and `exam: review` files used by the **Mockdown Exams** Obsidian plugin (`md-study-engine`). All files use UTF-8 encoding with `\n` (LF) line endings.

---

## 1. Quiz Format (`<subject>/quizzes/<quiz_id>.md`)

### Frontmatter

| Field | Required | Type / Rule | Example |
|---|---|---|---|
| `exam` | Yes | Literal `quiz` | `exam: quiz` |
| `format` | Yes | Literal `1` | `format: 1` |
| `quiz_id` | Yes | Globally unique `a-z0-9-` | `quiz_id: web-sec-01` |
| `title` | Yes | Non-empty string | `title: Web Security Basics` |
| `tags` | No | YAML list of tags (applied to every question) | `tags: [security, http]` |
| `time_min` | No | Positive integer (minutes) | `time_min: 20` |
| `source` | No | String describing source material | `source: "Lecture 4 slides"` |

### Question Headings & Properties

Each question starts with a level-2 heading:

```markdown
## <question_id> – Optional Short Title
- type: mc | free | card
- points: 3
- tags: tag-a, tag-b
- reference: Lecture 4, Slide 12
- shuffle: no
```

- `question_id`: lowercase letters, digits, hyphens (`a-z0-9-`), **globally unique across all quiz files in the vault** (recommended: `<quiz_id>-001`).
- `type`: required (`mc`, `free`, or `card`).
- `points`: positive number — **required for `free`**, optional for `mc` / `card` (default `1`).
- `tags`: optional comma-separated tags (merged with quiz-level `tags`).
- `reference`: optional citation (shown after submission and as Anki card footer).
- `shuffle`: optional `no`, valid **only** on `mc` questions.

### Allowed `###` Subsections

Unknown `###` section names (e.g. typos like `### Soluton`) fail validation. Never put `##` or `###` headings inside question/solution prose outside fenced code blocks (` ``` ` or `~~~`).

| Type | Required `###` sections | Optional `###` sections |
|---|---|---|
| `mc` | `### Question`, `### Options` | `### Explanation` |
| `free` | `### Question`, `### Solution` | `### Rubric` (strongly recommended), `### Explanation` |
| `card` | `### Question`, `### Solution` | `### Explanation` |

- `### Options` (`mc` only): `2–9` checklist lines (`- [ ] wrong` / `- [x] correct`), at least one `[x]`. More than one `[x]` makes the question multi-select.

### Complete Quiz Example

```markdown
---
exam: quiz
format: 1
quiz_id: web-sec-01
title: Web Security Basics
tags: [security, http]
time_min: 15
source: "Lecture 4 – Web Security"
---

## web-sec-01-001 – Cookie Flags
- type: mc
- tags: cookies, xss
- reference: OWASP Session Management

### Question
Which `Set-Cookie` attribute prevents JavaScript (`document.cookie`) from reading the cookie?

### Options
- [ ] Secure
- [x] HttpOnly
- [ ] SameSite=Strict

### Explanation
`HttpOnly` blocks client-side script access to the cookie.

## web-sec-01-002 – CSRF Defense
- type: free
- points: 3
- tags: csrf, auth
- reference: OWASP CSRF Cheat Sheet

### Question
Name two effective server-side defenses against Cross-Site Request Forgery (CSRF) and explain why each works.

### Solution
1. Synchronizer anti-CSRF tokens validated per session/request.
2. `SameSite=Lax` or `Strict` cookies combined with `Origin`/`Referer` header checks.

### Rubric
- 1 pt per defense accurately named (max 2 pts)
- 1 pt for explaining why a cross-site attacker cannot bypass them

## web-sec-01-003 – Perfect Forward Secrecy
- type: card
- tags: tls

### Question
Explain in your own words what Perfect Forward Secrecy (PFS) guarantees.

### Solution
Compromising the server's long-term private key does not allow an attacker to decrypt past recorded TLS sessions, because each session uses ephemeral key exchange (ECDHE).
```

---

## 2. Session Format (`<subject>/sessions/<session_id>.md` — Plugin-Written, Read-Only)

Never edit session files. Key fields you read when grading:

- Frontmatter: `exam: session`, `format: 1`, `session_id`, `quiz_id`, `quiz_title`, `mode: exam`, `status: in_progress | submitted`, `started_at`, `submitted_at`, optional `time_min`, `duration_s`, `overtime_s`.
- Per-answer blocks `## <answer_id>` (e.g. `## 2026-12-16_1803_web-sec-01#002`):
  - Metadata bullets: `question_id`, `type`, `tags`, `max_points`, optional `reference`, `duration_s`; for `mc`: `selected`, `correct`, `result` (`correct` | `incorrect`), optional `guessed: yes`.
  - `### Question`, `### Answer` (blockquote `> ...` or `> _(no answer)_`), `### Reference Solution`, optional `### Grading Rubric`.
- Trailing `## Reported Questions` (optional) and `## Summary`.

---

## 3. Review Format (`<subject>/reviews/<session_id>.md`)

Filename **must** match the session filename in `sessions/`.

### Structure

```markdown
---
exam: review
format: 1
session_id: 2026-12-16_1803_web-sec-01
date: 2026-12-16
reviewed_by: Agent
---

## Overall
- points: 3.5 / 5

Solid grasp of cookie flags and PFS; CSRF justification missed why the attacker cannot read the token.

## 2026-12-16_1803_web-sec-01#002
- points: 2
- error_types: missing-justification

### Feedback
Both defenses are named accurately (2/2), but the explanation of why Same-Origin Policy prevents an attacker from reading the CSRF token is missing (0/1).

## 2026-12-16_1803_web-sec-01#003
- points: 1

### Feedback
Accurate explanation of ephemeral key exchange protecting past sessions.

## Recommendations
1. Practice explaining *why* anti-CSRF tokens cannot be forged across origins (Same-Origin Policy). `csrf` `auth`
2. Re-drill `SameSite=Lax` vs `Strict` behavior on top-level navigations. `cookies`

## Question Corrections
- web-sec-01-002: Consider clarifying whether browser-side or server-side mechanisms are expected.

## Suggested Error Types
- missing-justification: Named the correct rule or mechanism without explaining why it applies.
```

### Review Rules
- Required frontmatter: `exam: review`, `format: 1`, `session_id`, `date` (`YYYY-MM-DD`). Optional: `reviewed_by`.
- Each `## <answer_id>` must match an `answer_id` in the corresponding session note.
- `- points: <number>` is **required** for `free` and answered `card` responses (`0 <= points <= max_points`), optional/ignored for `mc`.
- `- error_types: slug-a, slug-b` is optional; reuse existing slugs from `error-types.md` when present.
- `## Recommendations`: numbered list with optional trailing topic tags in backticks.
- `## Overall`, `## Question Corrections`, and `## Suggested Error Types` are optional.

---

## 4. Anki Compatibility Notes

When the student pushes a quiz set (or missed questions) from Mockdown Exams via AnkiConnect:
- Cards are created under the `Mockdown Exams` note type and matched on subsequent pushes via the tag `mse-id:<question_id>`.
- Keeping `question_id` stable across edits ensures existing Anki cards update in place without losing FSRS/review history.
- Markdown bold, italic, inline/fenced code, lists, tables, `[[wikilinks]]`, and LaTeX (`$...$`, `$$...$$`) convert automatically.
