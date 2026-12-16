import { type App, Modal, Notice, TFile } from "obsidian";
import type { FormatError } from "../formats";
import { buildFixQuizPrompt } from "../templates/agentFiles";

export interface ValidationIssueGroup {
  readonly filePath: string;
  readonly file: TFile | null;
  readonly errors: readonly FormatError[];
}

export class ValidationModal extends Modal {
  private readonly titleText: string;
  private readonly groups: readonly ValidationIssueGroup[];
  private readonly formatFilePath: string;
  private readonly onOpenNote?: (file: TFile, line: number) => Promise<void>;

  constructor(
    app: App,
    titleText: string,
    groups: readonly ValidationIssueGroup[],
    formatFilePath: string,
    onOpenNote?: (file: TFile, line: number) => Promise<void>,
  ) {
    super(app);
    this.titleText = titleText;
    this.groups = groups;
    this.formatFilePath = formatFilePath;
    this.onOpenNote = onOpenNote;
  }

  onOpen(): void {
    const { contentEl } = this;
    contentEl.empty();
    contentEl.addClass("mse-modal");

    this.titleEl.setText(this.titleText);

    const totalErrors = this.groups.reduce((sum, g) => sum + g.errors.length, 0);
    contentEl.createEl("p", {
      cls: "mse-muted",
      text: `Found ${totalErrors} validation error${totalErrors === 1 ? "" : "s"} across ${this.groups.length} file${this.groups.length === 1 ? "" : "s"}. Fix them directly or copy a ready-to-paste prompt for your AI agent.`,
    });

    const listWrap = contentEl.createDiv({ cls: "mse-validation-list" });

    for (const group of this.groups) {
      const card = listWrap.createDiv({ cls: "mse-validation-group" });
      const header = card.createDiv({ cls: "mse-validation-group-header" });
      header.createEl("code", { text: group.filePath });

      const groupActions = header.createDiv({ cls: "mse-btn-row" });

      if (group.file) {
        const openBtn = groupActions.createEl("button", {
          text: "Open note",
          cls: "mse-btn-sm",
        });
        openBtn.addEventListener("click", () => {
          void (async () => {
            const firstLine = group.errors.find((e) => e.line !== null)?.line ?? 1;
            if (this.onOpenNote) {
              await this.onOpenNote(group.file!, firstLine);
            } else {
              const leaf = this.app.workspace.getLeaf(false);
              await leaf.openFile(group.file!, {
                eState: { line: Math.max(0, firstLine - 1) },
              });
            }
            this.close();
          })();
        });
      }

      const copyBtn = groupActions.createEl("button", {
        text: "Copy fix prompt for agent",
        cls: "mse-btn-tinted mse-btn-sm",
      });
      copyBtn.addEventListener("click", () => {
        void (async () => {
          const prompt = buildFixQuizPrompt(group.filePath, group.errors, this.formatFilePath);
          await navigator.clipboard.writeText(prompt);
          new Notice("Fix prompt copied to clipboard.");
        })();
      });

      const ul = card.createEl("ul", { cls: "mse-error-ul" });
      for (const err of group.errors) {
        const li = ul.createEl("li", { cls: "mse-error-li" });
        if (err.line !== null) {
          li.createSpan({ cls: "mse-badge mse-badge-err", text: `Line ${err.line}` });
        }
        if (err.questionId) {
          li.createEl("code", { cls: "mse-error-qid", text: err.questionId });
        }
        li.createSpan({ cls: "mse-error-msg", text: err.message });
      }
    }

    const footer = contentEl.createDiv({ cls: "mse-modal-footer" });
    const closeBtn = footer.createEl("button", { text: "Close" });
    closeBtn.addEventListener("click", () => this.close());
  }

  onClose(): void {
    this.contentEl.empty();
  }
}
