// content.ts — manaba ページ上の統合エントリポイント

import { ManabaAutoLinker } from "./content/auto_linker.ts";
import { ManabaContentNavigator } from "./content/content_navigator.ts";
import { ManabaDownloadManager } from "./content/download_manager.ts";
import { ManabaFileRenamer } from "./content/file_renamer.ts";
import { ManabaHomeDashboard } from "./content/home_dashboard.ts";
import { ManabaKeyDownloader } from "./content/key_downloader.ts";
import { ManabaMaterialBulkDownloader } from "./content/material_bulk_downloader.ts";
import { ManabaNewsReader } from "./content/news_reader.ts";
import { ManabaNoticeHider } from "./content/notice_hider.ts";
import { ManabaPreviewManager } from "./content/preview_manager.ts";
import { ManabaReportDropHelper } from "./content/report_drop_helper.ts";
import { ManabaReportEditorHelper } from "./content/report_editor_helper.ts";
import { ManabaTextPreviewManager } from "./content/text_preview_manager.ts";
import { ManabaThemeManager } from "./content/theme_manager.ts";
import { ManabaThreadReader } from "./content/thread_reader.ts";
import { UiManager } from "./content/ui_manager.ts";
import { BrowserApi } from "./shared/browser_api.ts";
import { ConfigLoader } from "./shared/config_loader.ts";
import type { ExtensionConfig, ResolvedTheme, UserSettings } from "./types/config.ts";

interface ManagedFeature {
  init(settings: Partial<UserSettings>): unknown;
  updateSettings(settings: Partial<UserSettings>): unknown;
}

interface ThemeManagerLike {
  config: ExtensionConfig | null;
  applyCachedSync(): void;
  init(settings: Partial<UserSettings>): void;
  updateSettings(settings: Partial<UserSettings>): void;
  getResolvedTheme(): ResolvedTheme;
}

interface UiManagerLike {
  init(): Promise<void>;
  showFormattedToast(
    template: string | undefined,
    params: Record<string, string | number>,
    tone?: string,
  ): void;
}

interface ConfigLoaderLike {
  load(): Promise<ExtensionConfig>;
  getSettings(config: ExtensionConfig): Promise<UserSettings>;
}

export interface ContentAppDeps {
  ConfigLoader: ConfigLoaderLike;
  UiManager: new (config: ExtensionConfig, options?: { documentRef?: Document }) => UiManagerLike;
  ManabaThemeManager: new (
    config: ExtensionConfig | null,
    options?: { documentRef?: Document },
  ) => ThemeManagerLike;
  ManabaNoticeHider: new (
    config: ExtensionConfig,
    options?: { documentRef?: Document; uiManager?: UiManagerLike },
  ) => ManagedFeature;
  ManabaPreviewManager: new (
    config: ExtensionConfig,
    options?: { documentRef?: Document; uiManager?: UiManagerLike },
  ) => ManagedFeature;
  ManabaKeyDownloader: new (
    config: ExtensionConfig,
    uiManager: UiManagerLike,
    options?: { documentRef?: Document; previewManager?: ManagedFeature },
  ) => ManagedFeature;
  ManabaDownloadManager: new (
    config: ExtensionConfig,
    options?: { documentRef?: Document; uiManager?: UiManagerLike },
  ) => ManagedFeature;
  ManabaFileRenamer: new (config: ExtensionConfig, uiManager: UiManagerLike) => ManagedFeature;
  ManabaHomeDashboard: new (
    config: ExtensionConfig,
    options?: { documentRef?: Document; uiManager?: UiManagerLike },
  ) => ManagedFeature;
  ManabaReportEditorHelper: new (
    config: ExtensionConfig,
    options?: { documentRef?: Document; uiManager?: UiManagerLike },
  ) => ManagedFeature;
  ManabaReportDropHelper: new (
    config: ExtensionConfig,
    uiManager: UiManagerLike,
    options?: { documentRef?: Document },
  ) => ManagedFeature;
  ManabaContentNavigator: new (
    config: ExtensionConfig,
    options?: { documentRef?: Document; uiManager?: UiManagerLike },
  ) => ManagedFeature;
  ManabaMaterialBulkDownloader: new (
    config: ExtensionConfig,
    uiManager: UiManagerLike,
    options?: { documentRef?: Document },
  ) => ManagedFeature;
  ManabaTextPreviewManager: new (
    config: ExtensionConfig,
    options?: { documentRef?: Document; uiManager?: UiManagerLike },
  ) => ManagedFeature;
  ManabaAutoLinker: new (
    config: ExtensionConfig,
    options?: { documentRef?: Document },
  ) => ManagedFeature;
  ManabaThreadReader: new (config: ExtensionConfig, uiManager: UiManagerLike) => ManagedFeature;
  ManabaNewsReader: new (config: ExtensionConfig, uiManager: UiManagerLike) => ManagedFeature;
}

const DEFAULT_DEPS: ContentAppDeps = {
  ConfigLoader,
  UiManager: UiManager as unknown as ContentAppDeps["UiManager"],
  ManabaThemeManager: ManabaThemeManager as unknown as ContentAppDeps["ManabaThemeManager"],
  ManabaNoticeHider: ManabaNoticeHider as unknown as ContentAppDeps["ManabaNoticeHider"],
  ManabaPreviewManager: ManabaPreviewManager as unknown as ContentAppDeps["ManabaPreviewManager"],
  ManabaKeyDownloader: ManabaKeyDownloader as unknown as ContentAppDeps["ManabaKeyDownloader"],
  ManabaDownloadManager:
    ManabaDownloadManager as unknown as ContentAppDeps["ManabaDownloadManager"],
  ManabaFileRenamer: ManabaFileRenamer as unknown as ContentAppDeps["ManabaFileRenamer"],
  ManabaHomeDashboard: ManabaHomeDashboard as unknown as ContentAppDeps["ManabaHomeDashboard"],
  ManabaReportEditorHelper:
    ManabaReportEditorHelper as unknown as ContentAppDeps["ManabaReportEditorHelper"],
  ManabaReportDropHelper:
    ManabaReportDropHelper as unknown as ContentAppDeps["ManabaReportDropHelper"],
  ManabaContentNavigator:
    ManabaContentNavigator as unknown as ContentAppDeps["ManabaContentNavigator"],
  ManabaMaterialBulkDownloader:
    ManabaMaterialBulkDownloader as unknown as ContentAppDeps["ManabaMaterialBulkDownloader"],
  ManabaTextPreviewManager:
    ManabaTextPreviewManager as unknown as ContentAppDeps["ManabaTextPreviewManager"],
  ManabaAutoLinker: ManabaAutoLinker as unknown as ContentAppDeps["ManabaAutoLinker"],
  ManabaThreadReader: ManabaThreadReader as unknown as ContentAppDeps["ManabaThreadReader"],
  ManabaNewsReader: ManabaNewsReader as unknown as ContentAppDeps["ManabaNewsReader"],
};

/**
 * コンテンツスクリプト全体の初期化と設定同期を管理するコントローラ
 */
export class ManabaContentApp {
  doc: Document;
  deps: ContentAppDeps;
  config: ExtensionConfig | null;
  currentSettings: Partial<UserSettings> | null;
  runtimeListenersBound: boolean;
  ui: UiManagerLike | null;
  renamer: ManagedFeature | null;
  previewManager: ManagedFeature | null;
  noticeHider: ManagedFeature | null;
  themeManager: ThemeManagerLike | null;
  homeDashboard: ManagedFeature | null;
  reportEditorHelper: ManagedFeature | null;
  reportDropHelper: ManagedFeature | null;
  contentNavigator: ManagedFeature | null;
  materialBulkDownloader: ManagedFeature | null;
  textPreviewManager: ManagedFeature | null;
  autoLinker: ManagedFeature | null;
  threadReader: ManagedFeature | null;
  newsReader: ManagedFeature | null;
  keyDownloader: ManagedFeature | null;
  downloadManager: ManagedFeature | null;

  constructor(options: { documentRef?: Document; deps?: Partial<ContentAppDeps> } = {}) {
    this.doc = options.documentRef || globalThis.document;
    this.deps = { ...DEFAULT_DEPS, ...(options.deps || {}) };
    this.config = null;
    this.currentSettings = null;
    this.runtimeListenersBound = false;
    this.ui = null;
    this.renamer = null;
    this.previewManager = null;
    this.noticeHider = null;
    this.themeManager = null;
    this.homeDashboard = null;
    this.reportEditorHelper = null;
    this.reportDropHelper = null;
    this.contentNavigator = null;
    this.materialBulkDownloader = null;
    this.textPreviewManager = null;
    this.autoLinker = null;
    this.threadReader = null;
    this.newsReader = null;
    this.keyDownloader = null;
    this.downloadManager = null;
  }

  async start(): Promise<void> {
    try {
      // Stage 0: localStorage キャッシュからテーマを同期適用し白チラつき (FOUC) を防ぐ。
      this.themeManager = new this.deps.ManabaThemeManager(null, { documentRef: this.doc });
      this.themeManager.applyCachedSync();

      // Stage 1: config 読込後、UI テンプレート取得と設定取得を並列化し、
      // themeManager と noticeHider は ui.init() / DOMContentLoaded を待たずに最速起動する。
      this.config = await this.deps.ConfigLoader.load();
      this.ui = new this.deps.UiManager(this.config, { documentRef: this.doc });
      const uiReady = this.ui.init();
      const settings = await this.deps.ConfigLoader.getSettings(this.config);
      this.currentSettings = { ...this.config.defaults, ...settings };

      this.themeManager.config = this.config;
      this.themeManager.init(this.currentSettings);

      this.noticeHider = new this.deps.ManabaNoticeHider(this.config, {
        documentRef: this.doc,
        uiManager: this.ui,
      });
      void Promise.resolve(this.noticeHider.init(this.currentSettings)).catch((err) => {
        console.error("[manaba-ext] Notice hider initialization failed:", err);
      });

      // Stage 2: UI テンプレート準備完了後、DOMContentLoaded を待たずに
      // クリック横取り系と .key 先行プレビュー・事前変換を起動する。
      await uiReady;

      this.previewManager = new this.deps.ManabaPreviewManager(this.config, {
        documentRef: this.doc,
        uiManager: this.ui,
      });
      this.previewManager.init(this.currentSettings);

      this.keyDownloader = new this.deps.ManabaKeyDownloader(this.config, this.ui, {
        documentRef: this.doc,
        previewManager: this.previewManager,
      });
      this.keyDownloader.init(this.currentSettings);

      this.downloadManager = new this.deps.ManabaDownloadManager(this.config, {
        documentRef: this.doc,
        uiManager: this.ui,
      });
      this.downloadManager.init(this.currentSettings);

      this.#bindRuntimeListeners();

      // Stage 3: フォーム・テーブル全体を参照する機能は DOMContentLoaded 後に起動する。
      await this.#waitForDomReady();

      this.renamer = new this.deps.ManabaFileRenamer(this.config, this.ui);
      await this.renamer.init(this.currentSettings);

      this.homeDashboard = new this.deps.ManabaHomeDashboard(this.config, {
        documentRef: this.doc,
        uiManager: this.ui,
      });
      void Promise.resolve(this.homeDashboard.init(this.currentSettings)).catch((err) => {
        console.error("[manaba-ext] Home dashboard initialization failed:", err);
      });

      this.reportEditorHelper = new this.deps.ManabaReportEditorHelper(this.config, {
        documentRef: this.doc,
        uiManager: this.ui,
      });
      void Promise.resolve(this.reportEditorHelper.init(this.currentSettings)).catch((err) => {
        console.error("[manaba-ext] Report editor helper initialization failed:", err);
      });

      this.reportDropHelper = new this.deps.ManabaReportDropHelper(this.config, this.ui, {
        documentRef: this.doc,
      });
      this.reportDropHelper.init(this.currentSettings);

      this.contentNavigator = new this.deps.ManabaContentNavigator(this.config, {
        documentRef: this.doc,
        uiManager: this.ui,
      });
      void Promise.resolve(this.contentNavigator.init(this.currentSettings)).catch((err) => {
        console.error("[manaba-ext] Content navigator initialization failed:", err);
      });

      this.materialBulkDownloader = new this.deps.ManabaMaterialBulkDownloader(
        this.config,
        this.ui,
        {
          documentRef: this.doc,
        },
      );
      this.materialBulkDownloader.init(this.currentSettings);

      this.textPreviewManager = new this.deps.ManabaTextPreviewManager(this.config, {
        documentRef: this.doc,
        uiManager: this.ui,
      });
      this.textPreviewManager.init(this.#settingsWithResolvedTheme(this.currentSettings));

      this.autoLinker = new this.deps.ManabaAutoLinker(this.config, { documentRef: this.doc });
      this.autoLinker.init(this.currentSettings);

      this.threadReader = new this.deps.ManabaThreadReader(this.config, this.ui);
      this.threadReader.init(this.currentSettings);

      this.newsReader = new this.deps.ManabaNewsReader(this.config, this.ui);
      this.newsReader.init(this.currentSettings);
    } catch (err) {
      if (this.doc?.documentElement?.dataset) {
        this.doc.documentElement.dataset.manabaExtNoticeReady = "true";
      }
      throw err;
    }
  }

  #settingsWithResolvedTheme(settings: Partial<UserSettings>): Partial<UserSettings> {
    return {
      ...settings,
      textPreviewTheme: this.themeManager?.getResolvedTheme?.() || "light",
    };
  }

  #bindRuntimeListeners(): void {
    if (this.runtimeListenersBound) return;
    this.runtimeListenersBound = true;
    const api = BrowserApi.getRawApi();
    api?.storage?.onChanged?.addListener((changes, areaName) => {
      if (areaName !== "local" || !this.config) return;
      const key = this.config.storageKeys.settings;
      const newValue = changes[key]?.newValue as Partial<UserSettings> | undefined;
      if (newValue) {
        const updated: Partial<UserSettings> = { ...this.config.defaults, ...newValue };
        this.currentSettings = updated;
        this.themeManager?.updateSettings(updated);
        const themed = this.#settingsWithResolvedTheme(updated);
        this.renamer?.updateSettings(updated);
        this.previewManager?.updateSettings(updated);
        this.noticeHider?.updateSettings(updated);
        this.homeDashboard?.updateSettings(updated);
        this.reportEditorHelper?.updateSettings(updated);
        this.reportDropHelper?.updateSettings(updated);
        this.contentNavigator?.updateSettings(updated);
        this.materialBulkDownloader?.updateSettings(updated);
        this.textPreviewManager?.updateSettings(themed);
        this.autoLinker?.updateSettings(updated);
        this.threadReader?.updateSettings(updated);
        this.newsReader?.updateSettings(updated);
        this.keyDownloader?.updateSettings(updated);
        this.downloadManager?.updateSettings(updated);
      }
    });

    api?.runtime?.onMessage?.addListener((message) => {
      if (message?.type === "KEY_CONVERT_STATUS") {
        this.#handleBackgroundKeyStatus(message);
      }
      return undefined;
    });
  }

  #waitForDomReady(): Promise<void> {
    const doc = this.doc;
    if (doc?.readyState !== "loading") {
      return Promise.resolve();
    }
    return new Promise((resolve) => {
      doc.addEventListener("DOMContentLoaded", () => resolve(), { once: true });
    });
  }

  #handleBackgroundKeyStatus(message: Record<string, unknown>): void {
    if (!this.ui || !this.config) return;
    const ui = this.config.ui;
    const filename = String(message.filename || "");
    if (message.ok) {
      const tpl =
        message.source === "endpoint"
          ? ui?.keyConvertedEndpointNotice
          : message.source === "iwork-renderer"
            ? ui?.keyConvertedIworkNotice || ui?.keyConvertedEmbeddedNotice
            : ui?.keyConvertedEmbeddedNotice;
      this.ui.showFormattedToast(typeof tpl === "string" ? tpl : undefined, { filename }, "info");
    } else {
      const tpl = ui?.keyConvertUnsupportedNotice;
      this.ui.showFormattedToast(
        typeof tpl === "string" ? tpl : undefined,
        { filename },
        "warning",
      );
    }
  }
}

// テスト環境（ブラウザ以外の直接実行）での自動起動を回避
if (typeof globalThis.document !== "undefined" && !globalThis.__MANABA_EXT_TEST__) {
  const app = new ManabaContentApp();
  app.start().catch((err) => {
    console.error("[manaba-ext] Initialization failed:", err);
  });
}
