import { type App, TFile, TFolder, normalizePath } from "obsidian";
import { validatorBundle } from "./templates/validatorBundle";
import { parseAnkiStatsStrugglingIds } from "./anki/ankiStats";
import {
  CUSTOM_QUIZ_ID,
  type FormatError,
  FormatException,
  type GradedAttemptSource,
  type Question,
  type Quiz,
  type Review,
  type Session,
  type SessionScoreSummary,
  allocateSessionId,
  checkQuizzesUniqueness,
  collectPracticedQuestionIds,
  collectWeakQuestionIds,
  compareQuizDisplayOrder,
  computeSessionScore,
  createSessionFromQuiz,
  detectDocumentType,
  documentTypeFromFrontmatter,
  formatLocalIsoTimestamp,
  generateSessionIdBase,
  parseQuiz,
  parseReview,
  parseSession,
  pickClosestPath,
  pickHandwrittenPdf,
  worksheetNotePath,
  sessionIdFromFrontmatter,
  writeSession,
} from "./formats";
import {
  FORMAT_MD_CONTENT,
  OBSIDIAN_AGENTS_MD_CONTENT,
  STARTER_DEMO_QUIZ_MD,
  type SessionStorageMode,
  type SessionTargetDirs,
  type StudyPaths,
  detectExistingStudyFolder,
  joinVaultPath,
  resolveCustomExamSessionsDir,
  resolveReviewsDirForSession,
  resolveSessionDirsForQuiz,
  resolveStudyLayout,
} from "./templates/agentFiles";

// The first dev bundle shipped before builds included their own checksum.
const ORIGINAL_VALIDATOR_SHA256 = "59ac966a01cec96c61c432d27e40517974bd084a94d0d5ddbe445108413ec8da";

async function isManagedValidator(text: string): Promise<boolean> {
  const header = /^\/\/ Mockdown Exams validator sha256:([a-f0-9]{64})\n/.exec(text);
  const body = header ? text.slice(header[0].length) : text;
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(body));
  const hex = Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, "0")).join("");
  return hex === (header?.[1] ?? ORIGINAL_VALIDATOR_SHA256);
}

export interface QuizFileEntry {
  readonly file: TFile;
  readonly folder: string;
  readonly quiz: Quiz | null;
  readonly errors: readonly FormatError[];
}

export interface SessionFileEntry {
  readonly file: TFile;
  readonly session: Session | null;
  readonly errors: readonly FormatError[];
}

export interface ReviewLookupResult {
  readonly file: TFile;
  readonly review: Review | null;
  readonly errors: readonly FormatError[];
}

export interface SubmittedSessionSummaryEntry {
  readonly file: TFile;
  readonly session: Session;
  readonly reviewFile: TFile | null;
  readonly review: Review | null;
  readonly score: SessionScoreSummary;
}

interface CachedSessionParse {
  readonly mtime: number;
  readonly size: number;
  readonly session: Session | null;
  /** Format errors of a malformed session; `null` for unexpected (non-format) parse failures. */
  readonly errors: readonly FormatError[] | null;
}

interface CachedQuizParse {
  readonly mtime: number;
  readonly size: number;
  readonly quiz: Quiz | null;
  readonly errors: readonly FormatError[];
}

/** Source quiz and questions of a session, used to render it and to fill in its answer key. */
export interface SessionSources {
  readonly quizFile: TFile | null;
  readonly quiz: Quiz | null;
  readonly questionsById: Map<string, Question>;
}

interface CachedReviewParse {
  readonly mtime: number;
  readonly size: number;
  readonly sessionKey: string;
  readonly review: Review | null;
  readonly errors: readonly FormatError[];
}

/** Session/review notes by frontmatter `session_id` and by basename, built once per scan. */
interface SessionDocIndex {
  readonly byId: Map<string, TFile[]>;
  readonly byBasename: Map<string, TFile[]>;
}

export interface InitializeResult {
  readonly studyFolder: string;
  readonly created: string[];
  readonly skipped: string[];
}

export class VaultService {
  private readonly app: App;
  private readonly getStudyFolder: () => string;
  private readonly getSessionStorageMode: () => SessionStorageMode;
  private readonly pluginVersion: string;
  /**
   * Parsed session notes by path, reused while the file's mtime and size are unchanged.
   * Pure read cache: it is rebuilt from the notes on demand and never written anywhere.
   */
  private readonly sessionParseCache = new Map<string, CachedSessionParse>();
  /** Parsed review notes by path, keyed additionally by the session file they were validated against. */
  private readonly reviewParseCache = new Map<string, CachedReviewParse>();
  /** Parsed quiz notes by path, reused while the file's mtime and size are unchanged. */
  private readonly quizParseCache = new Map<string, CachedQuizParse>();
  /** Coalesces concurrent cold-cache scans (e.g. HubView's parallel queries) into a single pass. */
  private inFlightSessionScan: Promise<SessionFileEntry[]> | null = null;

  constructor(
    app: App,
    getStudyFolder: () => string,
    getSessionStorageMode: () => SessionStorageMode,
    pluginVersion: string,
  ) {
    this.app = app;
    this.getStudyFolder = getStudyFolder;
    this.getSessionStorageMode = getSessionStorageMode;
    this.pluginVersion = pluginVersion;
  }

  getStudyPaths(): StudyPaths {
    return resolveStudyLayout(this.getStudyFolder(), (vaultPath) =>
      this.vaultPathExists(vaultPath),
    );
  }

  getSessionDirsForQuiz(quizFilePath: string): SessionTargetDirs {
    return resolveSessionDirsForQuiz(
      quizFilePath,
      this.getStudyPaths(),
      this.getSessionStorageMode(),
      (vaultPath) => this.vaultPathExists(vaultPath),
    );
  }

  getReviewsDirForSession(sessionFilePath: string): string {
    return resolveReviewsDirForSession(
      sessionFilePath,
      this.getStudyPaths(),
      this.getSessionStorageMode(),
      (vaultPath) => this.vaultPathExists(vaultPath),
    );
  }

  getCustomExamSessionsDir(selectedQuizPaths: readonly string[]): string {
    return resolveCustomExamSessionsDir(
      selectedQuizPaths,
      this.getStudyPaths(),
      this.getSessionStorageMode(),
      (vaultPath) => this.vaultPathExists(vaultPath),
    );
  }

  vaultPathExists(vaultPath: string): boolean {
    if (!vaultPath) {
      return true;
    }
    return this.app.vault.getAbstractFileByPath(normalizePath(vaultPath)) !== null;
  }

  /** Detect whether another folder in the vault already holds FORMAT.md / AGENTS.md or a central study layout. */
  detectSuggestedStudyFolder(): string | null {
    const allLoaded = this.app.vault.getAllLoadedFiles();
    const folderPaths = allLoaded
      .filter((f): f is TFolder => f instanceof TFolder)
      .map((f) => f.path);
    const filePaths = allLoaded.filter((f): f is TFile => f instanceof TFile).map((f) => f.path);
    return detectExistingStudyFolder(folderPaths, this.getStudyFolder(), filePaths);
  }

  /**
   * Only upgrade an unmodified validator the plugin installed earlier. Never create one on load:
   * an executable file appears in the vault only after the user clicks "Initialize agent files".
   */
  async syncValidator(): Promise<boolean> {
    const paths = this.getStudyPaths();
    if (!validatorBundle || !this.vaultPathExists(paths.formatFile) || !this.vaultPathExists(paths.agentsFile)) {
      return false;
    }
    const path = joinVaultPath(paths.studyFolder, "validate.cjs");
    const vault = this.app.vault;
    if (!(await vault.adapter.exists(path))) return false;
    const current = await vault.adapter.read(path);
    if (current === validatorBundle || !(await isManagedValidator(current))) return false;

    // Compare again under the vault write lock in case an editor changed the file.
    const replace = (text: string) => text === current ? validatorBundle : text;
    const file = vault.getAbstractFileByPath(path);
    const result = file instanceof TFile
      ? await vault.process(file, replace)
      : await vault.adapter.process(path, replace);
    return result === validatorBundle;
  }

  async getAgentFilesStatus() {
    const paths = this.getStudyPaths();
    const hasFormatMd = this.vaultPathExists(paths.formatFile);
    const hasAgentsMd = this.vaultPathExists(paths.agentsFile);
    const validatorPath = joinVaultPath(paths.studyFolder, "validate.cjs");
    const adapter = this.app.vault.adapter;
    let validator: "missing" | "ready" | "different" | "unreadable" = "missing";
    try {
      if (await adapter.exists(validatorPath)) {
        validator = await adapter.read(validatorPath) === validatorBundle ? "ready" : "different";
      }
    } catch {
      validator = "unreadable";
    }
    return {
      paths, hasFormatMd, hasAgentsMd, validatorPath, validator,
      allReady: hasFormatMd && hasAgentsMd && validator !== "missing",
    };
  }

  /**
   * Fast frontmatter check via Obsidian metadataCache.
   * Returns `undefined` only when the file is not cached yet, `null` when cached with no exam type.
   */
  getCachedDocumentType(file: TFile): string | null | undefined {
    const cache = this.app.metadataCache.getFileCache(file);
    if (!cache) {
      return undefined;
    }
    return documentTypeFromFrontmatter(cache.frontmatter);
  }

  /** Document type from the metadata cache, or from the note's frontmatter if it isn't indexed yet. */
  async readDocumentType(file: TFile): Promise<string | null> {
    const cached = this.getCachedDocumentType(file);
    if (cached !== undefined) {
      return cached;
    }
    return detectDocumentType(await this.app.vault.cachedRead(file));
  }

  /**
   * Whether `path` is a quiz, session or review note this service has parsed. Lets views react to
   * deletes and renames, for which the metadata cache no longer knows the old path.
   */
  isKnownStudyPath(path: string): boolean {
    return (
      this.quizParseCache.has(path) ||
      this.sessionParseCache.has(path) ||
      this.reviewParseCache.has(path)
    );
  }

  /**
   * Discover and parse every quiz note across the entire vault. Unchanged notes come from an
   * in-memory cache (checked by mtime and size), so repeated calls only re-parse edited quizzes.
   */
  async discoverAllQuizzes(): Promise<QuizFileEntry[]> {
    const entries: QuizFileEntry[] = [];
    const seen = new Set<string>();

    for (const file of this.app.vault.getMarkdownFiles()) {
      const cachedType = this.getCachedDocumentType(file);
      let content: string | null = null;
      if (cachedType === undefined) {
        // Fallback only when Obsidian's metadata cache hasn't indexed a file yet
        content = await this.app.vault.cachedRead(file);
        if (detectDocumentType(content) !== "quiz") continue;
      } else if (cachedType !== "quiz") {
        continue;
      }

      seen.add(file.path);
      let cached = this.quizParseCache.get(file.path);
      if (!cached || cached.mtime !== file.stat.mtime || cached.size !== file.stat.size) {
        content ??= await this.app.vault.cachedRead(file);
        const parsed = parseQuizContent(content, file.path);
        cached = { mtime: file.stat.mtime, size: file.stat.size, ...parsed };
        this.quizParseCache.set(file.path, cached);
      }
      const folder = file.parent?.path && file.parent.path !== "/" ? file.parent.path : "";
      entries.push({ file, folder, quiz: cached.quiz, errors: cached.errors });
    }

    // Forget deleted, renamed or no-longer-quiz notes.
    for (const path of this.quizParseCache.keys()) {
      if (!seen.has(path)) this.quizParseCache.delete(path);
    }

    entries.sort((a, b) =>
      compareQuizDisplayOrder(
        { path: a.file.path, title: a.quiz?.title ?? a.file.basename },
        { path: b.file.path, title: b.quiz?.title ?? b.file.basename },
      ),
    );
    return entries;
  }

  /** Validate all quizzes in the vault, including cross-file duplicate ID checks. */
  async validateAllQuizzes(): Promise<{
    entries: QuizFileEntry[];
    duplicateErrors: Map<string, FormatError[]>;
  }> {
    const entries = await this.discoverAllQuizzes();
    const validQuizzes = entries
      .map((entry) => entry.quiz)
      .filter((quiz): quiz is Quiz => quiz !== null);
    const duplicateErrors = checkQuizzesUniqueness(validQuizzes);
    return { entries, duplicateErrors };
  }

  /** Parse a single quiz file strictly. */
  async loadQuizFile(file: TFile): Promise<{ quiz: Quiz | null; errors: readonly FormatError[] }> {
    return parseQuizContent(await this.app.vault.read(file), file.path);
  }

  /**
   * Source quiz and questions of a session, in one pass over the vault's quizzes: the quiz with
   * the session's `quiz_id`, or (mixed custom exams, deleted quizzes) each question found by
   * `question_id` in any quiz.
   */
  async findSessionSources(session: Session): Promise<SessionSources> {
    const entries = await this.discoverAllQuizzes();
    if (session.quizId !== CUSTOM_QUIZ_ID) {
      const match = entries.find((entry) => entry.quiz?.quizId === session.quizId);
      if (match?.quiz) {
        return {
          quizFile: match.file,
          quiz: match.quiz,
          questionsById: new Map(match.quiz.questions.map((q) => [q.questionId, q])),
        };
      }
    }
    const needed = new Set(session.answers.map((a) => a.questionId));
    const questionsById = new Map<string, Question>();
    for (const entry of entries) {
      for (const question of entry.quiz?.questions ?? []) {
        if (needed.has(question.questionId) && !questionsById.has(question.questionId)) {
          questionsById.set(question.questionId, question);
        }
      }
    }
    return { quizFile: null, quiz: null, questionsById };
  }

  /**
   * Every session note in the vault, parsed. Unchanged files come from an in-memory cache
   * (checked by mtime and size), so repeated calls only re-parse notes that were edited.
   * Concurrent calls share the same in-flight scan.
   */
  private scanSessionFiles(): Promise<SessionFileEntry[]> {
    if (this.inFlightSessionScan) {
      return this.inFlightSessionScan;
    }
    const scan = this.runSessionScan().finally(() => {
      if (this.inFlightSessionScan === scan) {
        this.inFlightSessionScan = null;
      }
    });
    this.inFlightSessionScan = scan;
    return scan;
  }

  private async runSessionScan(): Promise<SessionFileEntry[]> {
    const results: SessionFileEntry[] = [];
    const seen = new Set<string>();

    for (const file of this.app.vault.getMarkdownFiles()) {
      const cachedType = this.getCachedDocumentType(file);
      let content: string | null = null;
      if (cachedType === undefined) {
        // Fallback only when Obsidian's metadata cache hasn't indexed a file yet
        content = await this.app.vault.cachedRead(file);
        if (detectDocumentType(content) !== "session") continue;
      } else if (cachedType !== "session") {
        continue;
      }

      seen.add(file.path);
      let cached = this.sessionParseCache.get(file.path);
      if (!cached || cached.mtime !== file.stat.mtime || cached.size !== file.stat.size) {
        content ??= await this.app.vault.cachedRead(file);
        cached = parseSessionForCache(content, file);
        this.sessionParseCache.set(file.path, cached);
      }
      if (cached.session) {
        results.push({ file, session: cached.session, errors: [] });
      } else if (cached.errors) {
        results.push({ file, session: null, errors: cached.errors });
      }
    }

    // Forget deleted or renamed notes.
    for (const path of this.sessionParseCache.keys()) {
      if (!seen.has(path)) this.sessionParseCache.delete(path);
    }
    for (const path of this.reviewParseCache.keys()) {
      if (this.app.vault.getAbstractFileByPath(path) === null) this.reviewParseCache.delete(path);
    }
    return results;
  }

  /** Discover all in-progress session notes in the vault (malformed ones are listed with errors). */
  async discoverInProgressSessions(): Promise<SessionFileEntry[]> {
    const results = (await this.scanSessionFiles()).filter(
      (e) => e.session === null || e.session.status === "in_progress",
    );
    results.sort((a, b) => b.file.stat.mtime - a.file.stat.mtime);
    return results;
  }

  /** Parse a single session file strictly. */
  async loadSessionFile(
    file: TFile,
  ): Promise<{ session: Session | null; errors: readonly FormatError[]; content: string }> {
    const content = await this.app.vault.read(file);
    try {
      return { session: parseSession(content, file.path), errors: [], content };
    } catch (err: unknown) {
      if (err instanceof FormatException) {
        return { session: null, errors: err.errors, content };
      }
      return {
        content,
        session: null,
        errors: [
          {
            message: err instanceof Error ? err.message : String(err),
            path: file.path,
            line: null,
            questionId: null,
          },
        ],
      };
    }
  }

  /** Parse a single review file with fault tolerance for per-answer entries. */
  async loadReviewFile(file: TFile, session: Session | null = null): Promise<ReviewLookupResult> {
    const content = await this.app.vault.read(file);
    try {
      return { file, review: parseReview(content, file.path, session), errors: [] };
    } catch (err: unknown) {
      if (err instanceof FormatException) {
        return { file, review: null, errors: err.errors };
      }
      return {
        file,
        review: null,
        errors: [
          {
            message: err instanceof Error ? err.message : String(err),
            path: file.path,
            line: null,
            questionId: null,
          },
        ],
      };
    }
  }

  /** Locate and parse a matching review file (`reviews/<session_id>.md`) for a submitted session. */
  async findReviewForSession(
    session: Session,
    sessionFilePath: string,
    scan?: { readonly index: SessionDocIndex; readonly sessionFile: TFile },
  ): Promise<ReviewLookupResult | null> {
    const primaryReviewsDir = this.getReviewsDirForSession(sessionFilePath);
    const centralReviewsDir = this.getStudyPaths().reviewsDir;

    const candidatePaths = new Set<string>([
      normalizePath(joinVaultPath(primaryReviewsDir, `${session.sessionId}.md`)),
      normalizePath(joinVaultPath(centralReviewsDir, `${session.sessionId}.md`)),
    ]);

    const load = (file: TFile) =>
      scan ? this.loadReviewFileCached(file, session, scan.sessionFile) : this.loadReviewFile(file, session);

    for (const candidate of candidatePaths) {
      const abstract = this.app.vault.getAbstractFileByPath(candidate);
      if (abstract instanceof TFile) {
        return load(abstract);
      }
    }

    // Fallback: a review anywhere in the vault whose frontmatter session_id matches, closest to the session first.
    const fallback = this.findDocumentsForSessionId("review", session.sessionId, scan?.index);
    const pickedPath = pickClosestPath(
      fallback.map((file) => file.path),
      sessionFilePath,
    );
    const picked = fallback.find((file) => file.path === pickedPath);
    return picked ? load(picked) : null;
  }

  /** Like `loadReviewFile`, but reuses the parse while review and session file are unchanged. */
  private async loadReviewFileCached(
    file: TFile,
    session: Session,
    sessionFile: TFile,
  ): Promise<ReviewLookupResult> {
    const sessionKey = `${sessionFile.path}|${sessionFile.stat.mtime}|${sessionFile.stat.size}`;
    const cached = this.reviewParseCache.get(file.path);
    if (
      cached &&
      cached.mtime === file.stat.mtime &&
      cached.size === file.stat.size &&
      cached.sessionKey === sessionKey
    ) {
      return { file, review: cached.review, errors: cached.errors };
    }
    const result = await this.loadReviewFile(file, session);
    this.reviewParseCache.set(file.path, {
      mtime: file.stat.mtime,
      size: file.stat.size,
      sessionKey,
      review: result.review,
      errors: result.errors,
    });
    return result;
  }

  /** One pass over the metadata cache: review notes by `session_id` and by basename. */
  private buildReviewIndex(): SessionDocIndex {
    const byId = new Map<string, TFile[]>();
    const byBasename = new Map<string, TFile[]>();
    const push = (map: Map<string, TFile[]>, key: string, file: TFile) => {
      const list = map.get(key);
      if (list) list.push(file);
      else map.set(key, [file]);
    };
    for (const file of this.app.vault.getMarkdownFiles()) {
      if (this.getCachedDocumentType(file) !== "review") continue;
      const sid = this.getCachedSessionId(file);
      if (sid !== null) push(byId, sid, file);
      else push(byBasename, file.basename, file);
    }
    return { byId, byBasename };
  }

  /**
   * Find a session file matching `session_id`. When several match (e.g. sessions from older
   * plugin versions that were only unique per folder), prefer the one closest to `nearPath`.
   */
  async findSessionById(sessionId: string, nearPath: string | null = null): Promise<TFile | null> {
    const matches = this.findDocumentsForSessionId("session", sessionId);
    const pickedPath = pickClosestPath(
      matches.map((file) => file.path),
      nearPath,
    );
    return matches.find((file) => file.path === pickedPath) ?? null;
  }

  /**
   * Cached session or review notes for a session ID. Frontmatter `session_id` matches win;
   * a bare filename match is only used when no note declares that ID in its frontmatter.
   */
  private findDocumentsForSessionId(
    docType: "session" | "review",
    sessionId: string,
    index?: SessionDocIndex,
  ): TFile[] {
    if (index) {
      return index.byId.get(sessionId) ?? index.byBasename.get(sessionId) ?? [];
    }
    const byFrontmatter: TFile[] = [];
    const byBasename: TFile[] = [];
    for (const file of this.app.vault.getMarkdownFiles()) {
      if (this.getCachedDocumentType(file) !== docType) {
        continue;
      }
      const sid = this.getCachedSessionId(file);
      if (sid === sessionId) {
        byFrontmatter.push(file);
      } else if (sid === null && file.basename === sessionId) {
        byBasename.push(file);
      }
    }
    return byFrontmatter.length > 0 ? byFrontmatter : byBasename;
  }

  private getCachedSessionId(file: TFile): string | null {
    return sessionIdFromFrontmatter(this.app.metadataCache.getFileCache(file)?.frontmatter);
  }

  /** Every session ID already used by a session or review note anywhere in the vault. */
  private collectTakenSessionIds(): Set<string> {
    const taken = new Set<string>();
    for (const file of this.app.vault.getMarkdownFiles()) {
      const docType = this.getCachedDocumentType(file);
      if (docType !== "session" && docType !== "review") {
        continue;
      }
      taken.add(file.basename);
      const sid = this.getCachedSessionId(file);
      if (sid !== null) {
        taken.add(sid);
      }
    }
    return taken;
  }

  /** All parseable submitted sessions in the vault (malformed session notes are skipped). */
  private async loadSubmittedSessions(): Promise<Array<{ file: TFile; session: Session }>> {
    const candidates: Array<{ file: TFile; session: Session }> = [];
    for (const { file, session } of await this.scanSessionFiles()) {
      if (session?.status === "submitted") candidates.push({ file, session });
    }
    return candidates;
  }

  /**
   * Question IDs to repeat: the latest graded attempt (MC result or review points) was wrong,
   * partial, or guessed. Read-only scan of existing session and review notes.
   */
  async collectWeakQuestionIds(): Promise<Set<string>> {
    return collectWeakQuestionIds(await this.collectGradedHistory());
  }

  /**
   * Every submitted session with its review (only looked up when the session has open answers).
   * Feeds "Repeat mistakes", coverage and the dashboard readiness from a single scan.
   */
  async collectGradedHistory(): Promise<GradedAttemptSource[]> {
    const history: GradedAttemptSource[] = [];
    const index = this.buildReviewIndex();
    for (const { file, session } of await this.loadSubmittedSessions()) {
      const needsReview = session.answers.some((a) => a.type !== "mc");
      const review = needsReview
        ? ((await this.findReviewForSession(session, file.path, { index, sessionFile: file }))
            ?.review ?? null)
        : null;
      history.push({ session, review });
    }
    return history;
  }

  /** Question IDs answered in at least one submitted session ("material covered"). */
  async collectPracticedQuestionIds(): Promise<Set<string>> {
    const sessions = await this.loadSubmittedSessions();
    return collectPracticedQuestionIds(sessions.map((s) => s.session));
  }

  /** Discover recent submitted sessions (with matching review status & score) for Study Hub. */
  async discoverRecentSubmittedSessions(
    limit = 6,
    include: (session: Session) => boolean = () => true,
  ): Promise<SubmittedSessionSummaryEntry[]> {
    const candidates = (await this.loadSubmittedSessions()).filter((c) => include(c.session));

    candidates.sort((a, b) => {
      const timeA = a.session.submittedAt ?? a.session.startedAt;
      const timeB = b.session.submittedAt ?? b.session.startedAt;
      return timeB.localeCompare(timeA);
    });

    const top = candidates.slice(0, limit);
    const results: SubmittedSessionSummaryEntry[] = [];
    const index = this.buildReviewIndex();
    for (const item of top) {
      const reviewLookup = await this.findReviewForSession(item.session, item.file.path, {
        index,
        sessionFile: item.file,
      });
      const review = reviewLookup?.review ?? null;
      results.push({
        file: item.file,
        session: item.session,
        reviewFile: reviewLookup?.file ?? null,
        review,
        score: computeSessionScore(item.session, review),
      });
    }
    return results;
  }

  /** Where a subject's Anki report lives: in its module folder, or the study folder for the vault root. */
  getAnkiStatsPath(subjectFolder: string): string {
    const folder = normalizePath(subjectFolder || this.getStudyPaths().studyFolder || "");
    return folder && folder !== "/" ? `${folder}/anki-stats.md` : "anki-stats.md";
  }

  /** Create or overwrite `<subject>/anki-stats.md`. */
  async writeAnkiStatsReport(subjectFolder: string, markdown: string): Promise<TFile> {
    const path = this.getAnkiStatsPath(subjectFolder);
    const slash = path.lastIndexOf("/");
    if (slash > 0) await this.ensureFolder(path.slice(0, slash));
    const existing = this.app.vault.getAbstractFileByPath(path);
    if (existing instanceof TFile) {
      await this.app.vault.modify(existing, markdown);
      return existing;
    }
    return this.app.vault.create(path, markdown);
  }

  /**
   * Question IDs listed as struggling in any `anki-stats.md` report in the vault. Works offline:
   * it only reads the notes, never Anki.
   */
  async collectAnkiStrugglingQuestionIds(): Promise<Set<string>> {
    const ids = new Set<string>();
    for (const file of this.app.vault.getMarkdownFiles()) {
      const fm: Record<string, unknown> | undefined =
        this.app.metadataCache.getFileCache(file)?.frontmatter;
      if (fm) {
        if (fm["kind"] !== "anki-stats" || fm["generated_by"] !== "mockdown-exams") continue;
        const listed = fm["struggling_ids"];
        if (Array.isArray(listed)) {
          for (const id of listed as unknown[]) {
            if (typeof id === "string" && id) ids.add(id);
          }
          continue;
        }
      } else if (file.name !== "anki-stats.md") {
        continue; // not indexed yet: only worth reading under the report's own file name
      }
      const content = await this.app.vault.cachedRead(file);
      for (const id of parseAnkiStatsStrugglingIds(content)) ids.add(id);
    }
    return ids;
  }

  /** Ensure every segment of a vault-relative folder path exists. */
  async ensureFolder(folderPath: string): Promise<void> {
    const normalized = normalizePath(folderPath);
    if (!normalized || normalized === ".") {
      return;
    }
    const existing = this.app.vault.getAbstractFileByPath(normalized);
    if (existing instanceof TFolder) {
      return;
    }

    const parts = normalized.split("/");
    let current = "";
    for (const part of parts) {
      current = current ? `${current}/${part}` : part;
      const found = this.app.vault.getAbstractFileByPath(current);
      if (!found) {
        await this.app.vault.createFolder(current);
      }
    }
  }

  /** Create a collision-free new `in_progress` session file in the resolved sessions folder for this quiz. */
  async createNewSessionFile(
    quiz: Quiz,
    quizFilePath?: string,
    sessionsDirOverride?: string,
  ): Promise<{ session: Session; file: TFile }> {
    const sessionsDir =
      sessionsDirOverride ??
      this.getSessionDirsForQuiz(quizFilePath ?? quiz.path ?? "").sessionsDir;
    await this.ensureFolder(sessionsDir);

    const now = new Date();
    const baseId = generateSessionIdBase(quiz.quizId, now);
    const startedAt = formatLocalIsoTimestamp(now);

    // IDs must be unique across the whole vault, not only in this sessions/ folder:
    // reviews are matched by session ID, so a duplicate could show another session's review.
    const takenIds = this.collectTakenSessionIds();
    const sessionId = allocateSessionId(
      baseId,
      (id) =>
        takenIds.has(id) ||
        this.app.vault.getAbstractFileByPath(
          normalizePath(joinVaultPath(sessionsDir, `${id}.md`)),
        ) !== null,
    );

    const session = createSessionFromQuiz(quiz, sessionId, startedAt, "exam", this.pluginVersion);
    const targetPath = normalizePath(joinVaultPath(sessionsDir, `${sessionId}.md`));
    session.path = targetPath;

    const markdown = writeSession(session);
    const file = await this.app.vault.create(targetPath, markdown);
    return { session, file };
  }

  /**
   * Delete a submitted result: the session note and, if found, its review note. Uses the user's
   * "Deleted files" preference. Afterwards its questions no longer count as practiced or as
   * mistakes, because both are derived from the session notes in the vault.
   */
  async trashSubmittedSession(file: TFile, reviewFile: TFile | null): Promise<void> {
    const { session } = await this.loadSessionFile(file);
    if (!session || session.status !== "submitted") {
      throw new Error("Only submitted sessions can be deleted here.");
    }
    if (reviewFile) {
      await this.app.fileManager.trashFile(reviewFile);
    }
    await this.app.fileManager.trashFile(file);
  }

  /**
   * Abort an in-progress session: the file is deleted the way the user chose in Obsidian's
   * "Deleted files" setting, without grading. Submitted sessions are kept.
   */
  async trashInProgressSession(file: TFile): Promise<void> {
    const { session } = await this.loadSessionFile(file);
    if (!session || session.status !== "in_progress") {
      throw new Error("Only in-progress sessions can be aborted.");
    }
    // Respects the user's "Deleted files" preference (system trash, .trash or permanent).
    const worksheet = this.app.vault.getAbstractFileByPath(
      normalizePath(worksheetNotePath(file.path, session.sessionId)),
    );
    await this.app.fileManager.trashFile(file);
    // The blank worksheet note is plugin-generated and useless without its session.
    if (worksheet instanceof TFile) await this.app.fileManager.trashFile(worksheet);
  }

  /**
   * The filled-in handwritten PDF of a session: the newest PDF next to the session note whose
   * file name starts with the session ID. Null when there is none (yet).
   */
  findHandwrittenPdf(sessionFilePath: string, sessionId: string): TFile | null {
    const sessionFile = this.app.vault.getAbstractFileByPath(sessionFilePath);
    const folder = sessionFile?.parent;
    if (!folder) return null;
    const pdfs = folder.children.filter(
      (child): child is TFile => child instanceof TFile && child.extension.toLowerCase() === "pdf",
    );
    const picked = pickHandwrittenPdf(
      sessionId,
      pdfs.map((f) => ({ path: f.path, basename: f.basename, mtime: f.stat.mtime })),
    );
    return picked ? (pdfs.find((f) => f.path === picked.path) ?? null) : null;
  }

  /** Create or overwrite the printable worksheet note next to the session note. */
  async writeWorksheetNote(sessionFilePath: string, sessionId: string, markdown: string): Promise<TFile> {
    const path = normalizePath(worksheetNotePath(sessionFilePath, sessionId));
    const existing = this.app.vault.getAbstractFileByPath(path);
    if (existing instanceof TFile) {
      await this.app.vault.modify(existing, markdown);
      return existing;
    }
    return this.app.vault.create(path, markdown);
  }

  /**
   * Write the serialized Markdown session back to an existing vault file (atomically via
   * `Vault.process`). With `expectedContent`, the write is skipped when the file on disk no
   * longer matches it, i.e. something else (sync, an agent, the raw editor) changed the note
   * since it was loaded or last saved. `force` overwrites regardless.
   */
  async saveSessionFile(
    file: TFile,
    session: Session,
    options: { expectedContent?: string | null; force?: boolean } = {},
  ): Promise<{ saved: boolean; content: string }> {
    const markdown = writeSession(session);
    const expected = options.expectedContent ?? null;
    let conflict = false;
    const written = await this.app.vault.process(file, (current) => {
      if (!options.force && expected !== null && current !== expected) {
        conflict = true;
        return current;
      }
      return markdown;
    });
    return conflict ? { saved: false, content: written } : { saved: true, content: markdown };
  }

  /**
   * Create the shared agent folder and core files (FORMAT.md, AGENTS.md), plus an optional
   * starter demo quiz. Never overwrites existing files.
   */
  async initializeAgentFiles(options?: {
    includeStarterQuiz?: boolean;
  }): Promise<InitializeResult> {
    const paths = this.getStudyPaths();
    const mode = this.getSessionStorageMode();
    const created: string[] = [];
    const skipped: string[] = [];

    // In module mode, keep the shared study folder clean (only create subfolders in central mode or when seeding demo quiz)
    const folders: string[] = [paths.studyFolder];
    if (mode === "central") {
      folders.push(paths.quizzesDir, paths.sessionsDir, paths.reviewsDir);
    } else if (options?.includeStarterQuiz) {
      folders.push(paths.quizzesDir);
    }

    for (const dir of folders) {
      if (!dir) {
        continue;
      }
      const norm = normalizePath(dir);
      if (this.app.vault.getAbstractFileByPath(norm) === null) {
        await this.ensureFolder(norm);
        created.push(`${norm}/`);
      } else {
        skipped.push(`${norm}/`);
      }
    }

    const filesToSeed: Array<{ path: string; content: string }> = [
      { path: paths.formatFile, content: FORMAT_MD_CONTENT },
      { path: paths.agentsFile, content: OBSIDIAN_AGENTS_MD_CONTENT },
    ];

    if (validatorBundle) {
      filesToSeed.push({ path: joinVaultPath(paths.studyFolder, "validate.cjs"), content: validatorBundle });
    }

    if (options?.includeStarterQuiz) {
      filesToSeed.push({
        path: joinVaultPath(paths.quizzesDir, "md-study-engine-starter.md"),
        content: STARTER_DEMO_QUIZ_MD,
      });
    }

    for (const item of filesToSeed) {
      const norm = normalizePath(item.path);
      // Obsidian may not index non-Markdown files. Never overwrite an existing CLI.
      if (this.app.vault.getAbstractFileByPath(norm) === null && !(await this.app.vault.adapter.exists(norm))) {
        await this.app.vault.create(norm, item.content);
        created.push(norm);
      } else {
        skipped.push(norm);
      }
    }

    return {
      studyFolder: paths.studyFolder,
      created,
      skipped,
    };
  }
}

function parseQuizContent(
  content: string,
  path: string,
): { quiz: Quiz | null; errors: readonly FormatError[] } {
  try {
    return { quiz: parseQuiz(content, path), errors: [] };
  } catch (err: unknown) {
    if (err instanceof FormatException) {
      return { quiz: null, errors: err.errors };
    }
    return {
      quiz: null,
      errors: [
        {
          message: err instanceof Error ? err.message : String(err),
          path,
          line: null,
          questionId: null,
        },
      ],
    };
  }
}

function parseSessionForCache(content: string, file: TFile): CachedSessionParse {
  const base = { mtime: file.stat.mtime, size: file.stat.size };
  try {
    return { ...base, session: parseSession(content, file.path), errors: [] };
  } catch (err: unknown) {
    return {
      ...base,
      session: null,
      errors: err instanceof FormatException ? err.errors : null,
    };
  }
}
