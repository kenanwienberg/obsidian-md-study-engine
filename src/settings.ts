import { type App, Notice, PluginSettingTab, Setting } from "obsidian";
import type MdStudyEnginePlugin from "./main";
import type { SessionStorageMode } from "./templates/agentFiles";

export interface MdStudyEngineSettings {
  /** Vault-relative folder where shared FORMAT.md and AGENTS.md (and optional central data) live. */
  studyFolder: string;
  /** Where to save sessions/ and expect reviews/: inside each quiz's module folder (default) or in the central study folder. */
  sessionStorageMode: SessionStorageMode;
  /** Cover raw quiz & in-progress session Markdown behind a spoiler-free start screen by default. */
  hideQuizSourceByDefault: boolean;
  /** Show a subtle top action banner when viewing raw quiz or session notes. */
  showNoteBanner: boolean;
  /** Default debounce interval (ms) for vault autosave during an active exam. */
  autosaveDelayMs: number;
  /** Enable number keys 1-9 to select MC options on the active question. */
  enableMcNumberShortcuts: boolean;
  /** Internal flag so the Study Hub landing page opens automatically once on first activation. */
  hasOpenedHubOnFirstRun: boolean;
  /** Subject (module) folders hidden from the Study Hub and the exam mixer, e.g. last semester's. */
  archivedSubjectFolders: string[];
}

export const DEFAULT_SETTINGS: MdStudyEngineSettings = {
  studyFolder: "md-study-engine",
  sessionStorageMode: "module",
  hideQuizSourceByDefault: true,
  showNoteBanner: true,
  autosaveDelayMs: 800,
  enableMcNumberShortcuts: true,
  hasOpenedHubOnFirstRun: false,
  archivedSubjectFolders: [],
};

export class MdStudyEngineSettingTab extends PluginSettingTab {
  private readonly plugin: MdStudyEnginePlugin;

  constructor(app: App, plugin: MdStudyEnginePlugin) {
    super(app, plugin);
    this.plugin = plugin;
  }

  display(): void {
    const { containerEl } = this;
    containerEl.empty();

    new Setting(containerEl).setName("Study workspace").setHeading();

    new Setting(containerEl)
      .setName("Study hub & onboarding")
      .setDesc(
        "Open the interactive landing page to view how the agent-first workflow works, copy AI agent prompts, manage files, and launch quizzes.",
      )
      .addButton((btn) =>
        btn.setButtonText("Open study hub").onClick(() => {
          void this.plugin.openHubView();
        }),
      );

    const layout = this.plugin.vaultService.getStudyPaths();

    new Setting(containerEl)
      .setName("Shared study folder")
      .setDesc(
        "Vault-relative folder for shared agent files (FORMAT.md, AGENTS.md). Quizzes are always discovered anywhere in your vault.",
      )
      .addText((text) =>
        text
          .setPlaceholder("md-study-engine")
          .setValue(this.plugin.settings.studyFolder)
          .onChange(async (value) => {
            this.plugin.settings.studyFolder = value.trim();
            await this.plugin.saveSettings();
            this.plugin.refreshOpenHubViews();
          }),
      );

    new Setting(containerEl)
      .setName("Session & review location")
      .setDesc(
        "Module folder (recommended) saves sessions/ and expects reviews/ right inside each subject's folder next to its quizzes, keeping subject-specific AI projects isolated. Central mode saves everything under the shared study folder.",
      )
      .addDropdown((dropdown) =>
        dropdown
          .addOption("module", "Module folder (next to quiz — recommended)")
          .addOption("central", `Central study folder (${layout.sessionsDir}/)`)
          .setValue(this.plugin.settings.sessionStorageMode)
          .onChange(async (value) => {
            this.plugin.settings.sessionStorageMode = value === "central" ? "central" : "module";
            await this.plugin.saveSettings();
            this.plugin.refreshOpenHubViews();
            this.display();
          }),
      );

    new Setting(containerEl)
      .setName("Initialize agent files")
      .setDesc(
        "Creates FORMAT.md and AGENTS.md inside your shared study folder (never overwrites existing files).",
      )
      .addButton((btn) =>
        btn
          .setButtonText("Initialize files")
          .setCta()
          .onClick(async () => {
            const summary = await this.plugin.vaultService.initializeAgentFiles();
            if (summary.created.length === 0) {
              new Notice("All study folders and agent files already exist.");
            } else {
              new Notice(
                `Initialized ${summary.created.length} item(s) in "${summary.studyFolder || "/"}".`,
              );
            }
            this.plugin.refreshOpenHubViews();
            this.display();
          }),
      );

    new Setting(containerEl).setName("Exam experience").setHeading();

    new Setting(containerEl)
      .setName("Spoiler-free cover on quiz notes")
      .setDesc(
        "Displays a clean start screen over quiz notes and in-progress session notes so answer keys and solutions are never accidentally spoiled. You can reveal raw Markdown anytime with one click.",
      )
      .addToggle((toggle) =>
        toggle
          .setValue(this.plugin.settings.hideQuizSourceByDefault)
          .onChange(async (value) => {
            this.plugin.settings.hideQuizSourceByDefault = value;
            await this.plugin.saveSettings();
            this.plugin.refreshAllMarkdownBanners();
          }),
      );

    new Setting(containerEl)
      .setName("Show action banner on raw notes")
      .setDesc(
        "Displays a subtle top bar with quick exam actions when viewing raw quiz or submitted session Markdown.",
      )
      .addToggle((toggle) =>
        toggle.setValue(this.plugin.settings.showNoteBanner).onChange(async (value) => {
          this.plugin.settings.showNoteBanner = value;
          await this.plugin.saveSettings();
          this.plugin.refreshAllMarkdownBanners();
        }),
      );

    new Setting(containerEl)
      .setName("Number shortcuts (1–9) for multiple choice")
      .setDesc(
        "Press keys 1–9 during an exam (when not typing in a text field) to toggle options on the active multiple-choice question.",
      )
      .addToggle((toggle) =>
        toggle
          .setValue(this.plugin.settings.enableMcNumberShortcuts)
          .onChange(async (value) => {
            this.plugin.settings.enableMcNumberShortcuts = value;
            await this.plugin.saveSettings();
          }),
      );

    new Setting(containerEl)
      .setName("Autosave delay (ms)")
      .setDesc("Debounce delay before writing in-progress answers back to the session Markdown note.")
      .addSlider((slider) =>
        slider
          .setLimits(300, 3000, 100)
          .setValue(this.plugin.settings.autosaveDelayMs)
          .onChange(async (value) => {
            this.plugin.settings.autosaveDelayMs = value;
            await this.plugin.saveSettings();
          }),
      );
  }
}
