import { type App, TFile, TFolder, normalizePath } from "obsidian";
import {
  type FormatError,
  FormatException,
  type Quiz,
  type Session,
  checkQuizzesUniqueness,
  createSessionFromQuiz,
  detectDocumentType,
  formatLocalIsoTimestamp,
  generateSessionIdBase,
  parseQuiz,
  parseSession,
  writeSession,
} from "./formats";
import {
  FORMAT_MD_CONTENT,
  OBSIDIAN_AGENTS_MD_CONTENT,
  STARTER_DEMO_QUIZ_MD,
  STARTER_ERROR_TYPES_MD,
  type SessionStorageMode,
  type SessionTargetDirs,
  type StudyPaths,
  detectExistingStudyFolder,
  joinVaultPath,
  resolveReviewsDirForSession,
  resolveSessionDirsForQuiz,
  resolveStudyLayout,
} from "./templates/agentFiles";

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
    return resolveStudyLayout(this.getStudyFolder(), (vaultPath) => this.vaultPathExists(vaultPath));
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

  vaultPathExists(vaultPath: string): boolean {
    if (!vaultPath) {
      return true;
    }
    return this.app.vault.getAbstractFileByPath(normalizePath(vaultPath)) !== null;
  }

  /** Detect whether another folder in the vault already holds FORMAT.md / AGENTS.md or a central study layout. */
  detectSuggestedStudyFolder(): string | null {
    const allLoaded = this.app.vault.getAllLoadedFiles();
    const folderPaths = allLoaded.filter((f): f is TFolder => f instanceof TFolder).map((f) => f.path);
    const filePaths = allLoaded.filter((f): f is TFile => f instanceof TFile).map((f) => f.path);
    return detectExistingStudyFolder(folderPaths, this.getStudyFolder(), filePaths);
  }

  /** Check which core and optional agent files already exist in the current study folder. */
  getAgentFilesStatus(): {
    paths: StudyPaths;
    hasFormatMd: boolean;
    hasAgentsMd: boolean;
    hasErrorTypes: boolean;
    allReady: boolean;
  } {
    const paths = this.getStudyPaths();
    const hasFormatMd = this.vaultPathExists(paths.formatFile);
    const hasAgentsMd = this.vaultPathExists(paths.agentsFile);
    const hasErrorTypes = paths.errorTypesFile !== null;
    return {
      paths,
      hasFormatMd,
      hasAgentsMd,
      hasErrorTypes,
      // Core readiness depends only on FORMAT.md & AGENTS.md; error-types.md is strictly optional
      allReady: hasFormatMd && hasAgentsMd,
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
    const fm = cache.frontmatter as Record<string, unknown> | undefined;
    if (!fm) {
      return null;
    }
    const raw = fm["exam"] !== undefined ? fm["exam"] : fm["lernapp"];
    if (typeof raw !== "string") {
      return null;
    }
    const trimmed = raw.trim();
    if (trimmed === "sitzung") return "session";
    if (trimmed === "bewertung") return "review";
    if (trimmed === "fehlertypen") return "error_types";
    if (trimmed === "auswertung") return "analytics";
    return trimmed;
  }

  /** Discover and parse every quiz note across the entire vault. */
  async discoverAllQuizzes(): Promise<QuizFileEntry[]> {
    const markdownFiles = this.app.vault.getMarkdownFiles();
    const entries: QuizFileEntry[] = [];

    for (const file of markdownFiles) {
      const cachedType = this.getCachedDocumentType(file);
      let isQuiz = cachedType === "quiz";
      let content: string | null = null;

      // Fallback only when Obsidian's metadata cache hasn't indexed a file yet
      if (cachedType === undefined) {
        content = await this.app.vault.cachedRead(file);
        isQuiz = detectDocumentType(content) === "quiz";
      }

      if (!isQuiz) {
        continue;
      }

      if (content === null) {
        content = await this.app.vault.cachedRead(file);
      }

      const folder = file.parent?.path && file.parent.path !== "/" ? file.parent.path : "";
      try {
        const quiz = parseQuiz(content, file.path);
        entries.push({ file, folder, quiz, errors: [] });
      } catch (err: unknown) {
        const errors =
          err instanceof FormatException
            ? err.errors
            : [
                {
                  message: err instanceof Error ? err.message : String(err),
                  path: file.path,
                  line: null,
                  questionId: null,
                },
              ];
        entries.push({ file, folder, quiz: null, errors });
      }
    }

    entries.sort((a, b) => a.file.path.localeCompare(b.file.path));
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
    const content = await this.app.vault.read(file);
    try {
      return { quiz: parseQuiz(content, file.path), errors: [] };
    } catch (err: unknown) {
      if (err instanceof FormatException) {
        return { quiz: null, errors: err.errors };
      }
      return {
        quiz: null,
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

  /** Find a quiz note anywhere in the vault matching the given `quiz_id`. */
  async findQuizById(quizId: string): Promise<{ file: TFile; quiz: Quiz } | null> {
    const entries = await this.discoverAllQuizzes();
    for (const entry of entries) {
      if (entry.quiz && entry.quiz.quizId === quizId) {
        return { file: entry.file, quiz: entry.quiz };
      }
    }
    return null;
  }

  /** Discover all in-progress session notes in the vault. */
  async discoverInProgressSessions(): Promise<SessionFileEntry[]> {
    const markdownFiles = this.app.vault.getMarkdownFiles();
    const results: SessionFileEntry[] = [];

    for (const file of markdownFiles) {
      const cachedType = this.getCachedDocumentType(file);
      let isSession = cachedType === "session";
      let content: string | null = null;

      if (cachedType === undefined) {
        content = await this.app.vault.cachedRead(file);
        isSession = detectDocumentType(content) === "session";
      }

      if (!isSession) {
        continue;
      }

      if (content === null) {
        content = await this.app.vault.cachedRead(file);
      }
      try {
        const session = parseSession(content, file.path);
        if (session.status === "in_progress") {
          results.push({ file, session, errors: [] });
        }
      } catch (err: unknown) {
        if (err instanceof FormatException) {
          results.push({ file, session: null, errors: err.errors });
        }
      }
    }

    results.sort((a, b) => b.file.stat.mtime - a.file.stat.mtime);
    return results;
  }

  /** Parse a single session file strictly. */
  async loadSessionFile(
    file: TFile,
  ): Promise<{ session: Session | null; errors: readonly FormatError[] }> {
    const content = await this.app.vault.read(file);
    try {
      return { session: parseSession(content, file.path), errors: [] };
    } catch (err: unknown) {
      if (err instanceof FormatException) {
        return { session: null, errors: err.errors };
      }
      return {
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
  async createNewSessionFile(quiz: Quiz, quizFilePath?: string): Promise<{ session: Session; file: TFile }> {
    const targetDirs = this.getSessionDirsForQuiz(quizFilePath ?? quiz.path ?? "");
    await this.ensureFolder(targetDirs.sessionsDir);

    const now = new Date();
    const baseId = generateSessionIdBase(quiz.quizId, now);
    const startedAt = formatLocalIsoTimestamp(now);

    let sessionId = baseId;
    let counter = 2;
    while (
      this.app.vault.getAbstractFileByPath(
        normalizePath(joinVaultPath(targetDirs.sessionsDir, `${sessionId}.md`)),
      ) !== null
    ) {
      sessionId = `${baseId}-${counter}`;
      counter++;
    }

    const session = createSessionFromQuiz(quiz, sessionId, startedAt, "exam", this.pluginVersion);
    const targetPath = normalizePath(joinVaultPath(targetDirs.sessionsDir, `${sessionId}.md`));
    session.path = targetPath;

    const markdown = writeSession(session);
    const file = await this.app.vault.create(targetPath, markdown);
    return { session, file };
  }

  /** Write the serialized Markdown session back to an existing vault file. */
  async saveSessionFile(file: TFile, session: Session): Promise<void> {
    const markdown = writeSession(session);
    await this.app.vault.modify(file, markdown);
  }

  /**
   * Create study folders and core agent files (FORMAT.md, AGENTS.md), plus optional
   * recommended extras (starter error-types.md and demo quiz). Never overwrites existing files.
   */
  async initializeAgentFiles(options?: {
    includeStarterQuiz?: boolean;
    includeErrorTypes?: boolean;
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

    if (options?.includeErrorTypes && paths.errorTypesFile === null) {
      filesToSeed.push({
        path: paths.recommendedErrorTypesFile,
        content: STARTER_ERROR_TYPES_MD,
      });
    }

    if (options?.includeStarterQuiz) {
      filesToSeed.push({
        path: joinVaultPath(paths.quizzesDir, "md-study-engine-starter.md"),
        content: STARTER_DEMO_QUIZ_MD,
      });
    }

    for (const item of filesToSeed) {
      const norm = normalizePath(item.path);
      if (this.app.vault.getAbstractFileByPath(norm) === null) {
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
