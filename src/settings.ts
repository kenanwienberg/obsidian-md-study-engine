import { type App, Notice, Platform, PluginSettingTab, Setting } from "obsidian";
import { testAnkiConnection } from "./anki/ankiConnect";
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
  /** Session IDs of results hidden from "Recent results" (they still count as practice history). */
  archivedSessionIds: string[];
  /**
   * Manual exam dates ("YYYY-MM-DD") keyed by normalized subject folder ("" = vault root). They
   * take priority over `exam_date` frontmatter found in the subject's notes.
   */
  subjectExamDates: Record<string, string>;
  /** Opt-in: allow pushing questions to Anki through the AnkiConnect add-on (desktop only). */
  ankiConnectEnabled: boolean;
  /** AnkiConnect endpoint. */
  ankiConnectUrl: string;
  /** Optional parent deck all pushed decks are nested under. */
  ankiRootDeck: string;
  /** Run Anki's sync after each push. */
  ankiAutoSync: boolean;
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
  archivedSessionIds: [],
  subjectExamDates: {},
  ankiConnectEnabled: false,
  ankiConnectUrl: "http://127.0.0.1:8765",
  ankiRootDeck: "",
  ankiAutoSync: true,
};

/** One settings row: name and description plus a builder that adds its control. */
interface SettingRow {
  readonly name: string;
  readonly desc: string;
  readonly build: (setting: Setting) => void;
}

interface SettingSection {
  readonly heading: string;
  readonly rows: readonly SettingRow[];
}

export class MdStudyEngineSettingTab extends PluginSettingTab {
  private readonly plugin: MdStudyEnginePlugin;

  constructor(app: App, plugin: MdStudyEnginePlugin) {
    super(app, plugin);
    this.plugin = plugin;
  }

  /**
   * Obsidian 1.13+: declarative settings, so every row shows up in the settings search.
   * The rows are the same as in the fallback below; each one renders its own control.
   */
  getSettingDefinitions() {
    return this.sections().map((section) => ({
      type: "group" as const,
      heading: section.heading,
      items: section.rows.map((row) => ({
        name: row.name,
        desc: row.desc,
        render: (setting: Setting) => {
          // Name and description come from the definition; setting them again is harmless.
          setting.setName(row.name).setDesc(row.desc);
          row.build(setting);
        },
      })),
    }));
  }

  /** Fallback for Obsidian versions before 1.13, which render the tab imperatively. */
  display(): void {
    this.renderImperatively();
  }

  private renderImperatively(): void {
    const { containerEl } = this;
    containerEl.empty();
    for (const section of this.sections()) {
      new Setting(containerEl).setName(section.heading).setHeading();
      for (const row of section.rows) {
        const setting = new Setting(containerEl).setName(row.name).setDesc(row.desc);
        row.build(setting);
      }
    }
  }

  private sections(): SettingSection[] {
    const layout = this.plugin.vaultService.getStudyPaths();
    return [
      {
        heading: "Study workspace",
        rows: [
          {
            name: "Study hub & onboarding",
            desc: "Open the interactive landing page to view how the agent-first workflow works, copy AI agent prompts, manage files, and launch quizzes.",
            build: (setting) => {
              setting.addButton((btn) =>
                btn.setButtonText("Open study hub").onClick(() => {
                  void this.plugin.openHubView();
                }),
              );
            },
          },
          {
            name: "Shared study folder",
            desc: "Vault-relative folder for shared agent files (FORMAT.md, AGENTS.md). Quizzes are always discovered anywhere in your vault.",
            build: (setting) => {
              setting.addText((text) =>
                text
                  .setPlaceholder("md-study-engine")
                  .setValue(this.plugin.settings.studyFolder)
                  .onChange(async (value) => {
                    this.plugin.settings.studyFolder = value.trim();
                    await this.plugin.saveSettings();
                    this.plugin.refreshOpenHubViews();
                  }),
              );
            },
          },
          {
            name: "Session & review location",
            desc: "Module folder (recommended) saves sessions/ and expects reviews/ right inside each subject's folder next to its quizzes, keeping subject-specific AI projects isolated. Central mode saves everything under the shared study folder.",
            build: (setting) => {
              setting.addDropdown((dropdown) =>
                dropdown
                  .addOption("module", "Module folder (next to quiz — recommended)")
                  .addOption("central", `Central study folder (${layout.sessionsDir}/)`)
                  .setValue(this.plugin.settings.sessionStorageMode)
                  .onChange(async (value) => {
                    this.plugin.settings.sessionStorageMode =
                      value === "central" ? "central" : "module";
                    await this.plugin.saveSettings();
                    this.plugin.refreshOpenHubViews();
                  }),
              );
            },
          },
          {
            name: "Initialize agent files",
            desc: "Creates FORMAT.md, AGENTS.md and validate.cjs inside your shared study folder (never overwrites existing files).",
            build: (setting) => {
              setting.addButton((btn) =>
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
                  }),
              );
            },
          },
        ],
      },
      {
        heading: "Exam experience",
        rows: [
          {
            name: "Spoiler-free cover on quiz notes",
            desc: "Displays a clean start screen over quiz notes and in-progress session notes so answer keys and solutions are never accidentally spoiled. You can reveal raw Markdown anytime with one click.",
            build: (setting) => {
              setting.addToggle((toggle) =>
                toggle
                  .setValue(this.plugin.settings.hideQuizSourceByDefault)
                  .onChange(async (value) => {
                    this.plugin.settings.hideQuizSourceByDefault = value;
                    await this.plugin.saveSettings();
                    this.plugin.refreshAllMarkdownBanners();
                  }),
              );
            },
          },
          {
            name: "Show action banner on raw notes",
            desc: "Displays a subtle top bar with quick exam actions when viewing raw quiz or submitted session Markdown.",
            build: (setting) => {
              setting.addToggle((toggle) =>
                toggle.setValue(this.plugin.settings.showNoteBanner).onChange(async (value) => {
                  this.plugin.settings.showNoteBanner = value;
                  await this.plugin.saveSettings();
                  this.plugin.refreshAllMarkdownBanners();
                }),
              );
            },
          },
          {
            name: "Number shortcuts (1–9) for multiple choice",
            desc: "Press keys 1–9 during an exam (when not typing in a text field) to toggle options on the active multiple-choice question.",
            build: (setting) => {
              setting.addToggle((toggle) =>
                toggle
                  .setValue(this.plugin.settings.enableMcNumberShortcuts)
                  .onChange(async (value) => {
                    this.plugin.settings.enableMcNumberShortcuts = value;
                    await this.plugin.saveSettings();
                  }),
              );
            },
          },
          {
            name: "Autosave delay (ms)",
            desc: "Debounce delay before writing in-progress answers back to the session Markdown note.",
            build: (setting) => {
              setting.addSlider((slider) =>
                slider
                  .setLimits(300, 3000, 100)
                  .setValue(this.plugin.settings.autosaveDelayMs)
                  .onChange(async (value) => {
                    this.plugin.settings.autosaveDelayMs = value;
                    await this.plugin.saveSettings();
                  }),
              );
            },
          },
        ],
      },
      {
        heading: "AnkiConnect",
        rows: [
          {
            name: "Send questions to Anki",
            desc: Platform.isDesktopApp
              ? "Lets you push questions as flashcards through the AnkiConnect add-on. Anki must be running. Cards are recognized by their mse-id tag, so later pushes update them instead of adding duplicates. Cards you imported yourself without that tag are not recognized."
              : "Only available in the desktop app.",
            build: (setting) => {
              setting.addToggle((toggle) =>
                toggle
                  .setValue(this.plugin.settings.ankiConnectEnabled)
                  .setDisabled(!Platform.isDesktopApp)
                  .onChange(async (value) => {
                    this.plugin.settings.ankiConnectEnabled = value;
                    await this.plugin.saveSettings();
                    this.plugin.refreshOpenHubViews();
                  }),
              );
            },
          },
          {
            name: "AnkiConnect URL",
            desc: "Address of the AnkiConnect add-on.",
            build: (setting) => {
              setting.addText((text) =>
                text
                  .setPlaceholder(DEFAULT_SETTINGS.ankiConnectUrl)
                  .setValue(this.plugin.settings.ankiConnectUrl)
                  .onChange(async (value) => {
                    this.plugin.settings.ankiConnectUrl =
                      value.trim() || DEFAULT_SETTINGS.ankiConnectUrl;
                    await this.plugin.saveSettings();
                  }),
              );
            },
          },
          {
            name: "Root deck",
            desc: "Optional parent deck. Decks are created as root deck, subject, then set title. Changing it later moves cards that were already pushed, without duplicating them.",
            build: (setting) => {
              setting.addText((text) =>
                text
                  .setPlaceholder("Mockdown")
                  .setValue(this.plugin.settings.ankiRootDeck)
                  .onChange(async (value) => {
                    this.plugin.settings.ankiRootDeck = value.trim();
                    await this.plugin.saveSettings();
                  }),
              );
            },
          },
          {
            name: "Sync after sending",
            desc: "Ask Anki to sync with AnkiWeb after each push. A failed sync never blocks the push.",
            build: (setting) => {
              setting.addToggle((toggle) =>
                toggle.setValue(this.plugin.settings.ankiAutoSync).onChange(async (value) => {
                  this.plugin.settings.ankiAutoSync = value;
                  await this.plugin.saveSettings();
                }),
              );
            },
          },
          {
            name: "Test connection",
            desc: "Checks that Anki is running with AnkiConnect installed.",
            build: (setting) => {
              setting.addButton((btn) =>
                btn.setButtonText("Test connection").onClick(async () => {
                  try {
                    const version = await testAnkiConnection(this.plugin.settings.ankiConnectUrl);
                    new Notice(`Connected to AnkiConnect (API version ${version}).`);
                  } catch (err) {
                    new Notice(err instanceof Error ? err.message : String(err));
                  }
                }),
              );
            },
          },
        ],
      },
    ];
  }
}
