import { existsSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { parseArgs } from "node:util";
import {
  checkQuizzesUniqueness, createFormatError,
  FormatException, formatErrorToString, parseQuiz, parseReview, parseSession, validateReview, type Quiz,
} from "../formats";
import { identify, markdown, read } from "./files";
import { queryVault, renderQuery } from "./queries";
import { checkReview, checkRubrics, diagnostic, type Diagnostic } from "../formats/validation";

function print(text: string) { process.stdout.write(text + "\n"); }

const usage = [
  "node validate.cjs [--strict] [--json] [--catalog path] [--vault folder] [file.md ...]",
  "node validate.cjs pending-reviews [--vault folder] [--subject relative-folder] [--json]",
  "node validate.cjs profile [--vault folder] [--subject relative-folder] [--json]",
].join("\n");
function loadCatalog(root: string, explicit?: string): Set<string> | undefined {
  const paths = [root, __dirname].flatMap(dir =>
    ["error-types.md", "fehlertypen.md"].map(name => join(dir, name)));
  const file = explicit ?? paths.find(p => existsSync(p));
  if (!file) return undefined;
  return new Set([...read(file).matchAll(/^-\s+`?([\w-]+)`?\s*:/gm)].map(m => m[1]!));
}

function validate(files: string[], strict: boolean, vault?: string, catalog?: string) {
  const issues: Diagnostic[] = [];
  const quizzes: Quiz[] = [];
  const counts = { quizzes: 0, questions: 0, mc: 0, free: 0, card: 0, points: 0, sessions: 0, reviews: 0 };
  const targets = new Set(files.map(p => resolve(p)));
  const paths = new Set(targets);
  if (vault) for (const path of markdown(resolve(vault))) paths.add(path);
  const sessions = new Map<string, ReturnType<typeof parseSession>>();
  function sessionAt(path: string, text?: string) {
    const cached = sessions.get(path);
    if (cached) return cached;
    const session = parseSession(text ?? read(path), path);
    sessions.set(path, session);
    return session;
  }
  for (const path of paths) {
    try {
      const text = read(path);
      const explicit = targets.has(path);
      const type = identify(path, text, explicit);
      if (type === "quiz") {
        const quiz = parseQuiz(text, path);
        quizzes.push(quiz);
        counts.quizzes++;
        counts.questions += quiz.questions.length;
        for (const question of quiz.questions) {
          counts[question.type]++;
          counts.points += question.points;
        }
        if (strict) issues.push(...checkRubrics(quiz));
      } else if (type === "session" || type === "review") {
        const root = dirname(dirname(path));
        const doc = type === "session" ? sessionAt(path, text) : parseReview(text, path);
        if (strict && basename(path) !== doc.sessionId + ".md") {
          issues.push(diagnostic(createFormatError("Filename must match session_id.", path)));
        }
        if ("answers" in doc) {
          counts.sessions++;
          continue;
        }
        counts.reviews++;
        const sessionFile = ["sessions", "sitzungen"]
          .map(dir => join(root, dir, basename(path)))
          .find(p => existsSync(p));
        if (!sessionFile) throw new Error("Missing matching session in sibling sessions/ or sitzungen/.");
        const session = sessionAt(sessionFile);
        const review = validateReview(doc, session);
        issues.push(...checkReview(review, session, strict, strict ? loadCatalog(root, catalog) : undefined));
      } else if (explicit) {
        throw new Error("Expected an exam quiz, session or review.");
      }
    } catch (e) {
      if (e instanceof FormatException) issues.push(...e.errors.map(err => diagnostic(err)));
      else issues.push(diagnostic(createFormatError(e instanceof Error ? e.message : String(e), path)));
    }
  }
  for (const errors of checkQuizzesUniqueness(quizzes).values()) {
    issues.push(...errors.map(e => diagnostic(e)));
  }
  const errors = issues.filter(i => i.severity === "error").length;
  return { ok: !errors, ...counts, errors, warnings: issues.length - errors, issues };
}

try {
  const { values, positionals } = parseArgs({ allowPositionals: true, options: {
    strict: { type: "boolean" }, json: { type: "boolean" }, help: { type: "boolean" },
    vault: { type: "string" }, subject: { type: "string" }, catalog: { type: "string" },
  } });
  const command = positionals[0];
  if (values.help) print(usage);
  else if (command === "profile" || command === "pending-reviews") {
    if (positionals.length !== 1 || values.strict || values.catalog !== undefined) throw new Error(usage);
    const result = queryVault(command, resolve(values.vault ?? "."), values.subject);
    print(values.json ? JSON.stringify(result) : renderQuery(result));
    process.exitCode = result.ok ? 0 : 1;
  } else {
    if (values.subject !== undefined || (!values.vault && !positionals.length)) throw new Error(usage);
    const result = validate(positionals, !!values.strict, values.vault, values.catalog);
    if (values.json) print(JSON.stringify(result));
    else {
      for (const issue of result.issues) print(issue.severity + ": " + formatErrorToString(issue));
      print(`Quizzes: ${result.quizzes}, sessions: ${result.sessions}, reviews: ${result.reviews}.`);
      if (result.quizzes) {
        print(`Questions: ${result.questions} (MC: ${result.mc}, free: ${result.free}, cards: ${result.card}). Points: ${result.points}.`);
      }
      print(`Errors: ${result.errors}, warnings: ${result.warnings}.`);
    }
    process.exitCode = result.ok ? 0 : 1;
  }
} catch (e) {
  const message = e instanceof Error ? e.message : String(e);
  if (process.argv.includes("--json")) print(JSON.stringify({ ok: false, error: message }));
  else console.error(message);
  process.exitCode = 2;
}
