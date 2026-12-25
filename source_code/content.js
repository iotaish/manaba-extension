// content.js — manaba ページ上の統合エントリポイント

(() => {
  const root = globalThis.ManabaExt ?? (globalThis.ManabaExt = {});

  /**
   * コンテンツスクリプト全体の初期化と設定同期を管理するコントローラ
   */
  class ManabaContentApp {
    /**
     * @param {{ documentRef?: Document }} [options]
     */
    constructor(options = {}) {
      this.doc = options.documentRef || globalThis.document;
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

    async start() {
      try {
        // Stage 0: localStorage キャッシュからテーマを同期適用し白チラつき (FOUC) を防ぐ。
        this.themeManager = root.ManabaThemeManager
          ? new root.ManabaThemeManager(null, { documentRef: this.doc })
          : null;
        this.themeManager?.applyCachedSync?.();

        // Stage 1: config 読込後、UI テンプレート取得と設定取得を並列化し、
        // themeManager と noticeHider は ui.init() / DOMContentLoaded を待たずに最速起動する。
        this.config = await root.ConfigLoader.load();
        this.ui = new root.UiManager(this.config, { documentRef: this.doc });
        const uiReady = this.ui.init();
        const settings = await root.ConfigLoader.getSettings(this.config);
        this.currentSettings = { ...this.config.defaults, ...settings };

        if (this.themeManager) {
          this.themeManager.config = this.config;
          this.themeManager.init(this.currentSettings);
        }

        this.noticeHider = root.ManabaNoticeHider
          ? new root.ManabaNoticeHider(this.config, {
            documentRef: this.doc,
            uiManager: this.ui,
          })
          : null;
        if (this.noticeHider) {
          void this.noticeHider.init(this.currentSettings).catch((err) => {
            console.error("[manaba-ext] Notice hider initialization failed:", err);
          });
        }

        // Stage 2: UI テンプレート準備完了後、DOMContentLoaded を待たずに
        // クリック横取り系と .key 先行プレビュー・事前変換を起動する。
        await uiReady;

        this.previewManager = root.ManabaPreviewManager
          ? new root.ManabaPreviewManager(this.config, {
            documentRef: this.doc,
            uiManager: this.ui,
          })
          : null;
        this.previewManager?.init(this.currentSettings);

        this.keyDownloader = new root.ManabaKeyDownloader(this.config, this.ui, {
          documentRef: this.doc,
          previewManager: this.previewManager,
        });
        this.keyDownloader.init(this.currentSettings);

        this.downloadManager = root.ManabaDownloadManager
          ? new root.ManabaDownloadManager(this.config, {
            documentRef: this.doc,
            uiManager: this.ui,
          })
          : null;
        this.downloadManager?.init(this.currentSettings);

        this.#bindRuntimeListeners();

        // Stage 3: フォーム・テーブル全体を参照する機能は DOMContentLoaded 後に起動する。
        await this.#waitForDomReady();

        this.renamer = new root.ManabaFileRenamer(this.config, this.ui);
        await this.renamer.init(this.currentSettings);

        this.homeDashboard = root.ManabaHomeDashboard
          ? new root.ManabaHomeDashboard(this.config, {
            documentRef: this.doc,
            uiManager: this.ui,
          })
          : null;
        if (this.homeDashboard) {
          void this.homeDashboard.init(this.currentSettings).catch((err) => {
            console.error("[manaba-ext] Home dashboard initialization failed:", err);
          });
        }

        this.reportEditorHelper = root.ManabaReportEditorHelper
          ? new root.ManabaReportEditorHelper(this.config, {
            documentRef: this.doc,
            uiManager: this.ui,
          })
          : null;
        if (this.reportEditorHelper) {
          void this.reportEditorHelper.init(this.currentSettings).catch((err) => {
            console.error("[manaba-ext] Report editor helper initialization failed:", err);
          });
        }

        this.reportDropHelper = root.ManabaReportDropHelper
          ? new root.ManabaReportDropHelper(this.config, this.ui, {
            documentRef: this.doc,
          })
          : null;
        this.reportDropHelper?.init(this.currentSettings);

        this.contentNavigator = root.ManabaContentNavigator
          ? new root.ManabaContentNavigator(this.config, {
            documentRef: this.doc,
            uiManager: this.ui,
          })
          : null;
        if (this.contentNavigator) {
          void this.contentNavigator.init(this.currentSettings).catch((err) => {
            console.error("[manaba-ext] Content navigator initialization failed:", err);
          });
        }

        this.materialBulkDownloader = root.ManabaMaterialBulkDownloader
          ? new root.ManabaMaterialBulkDownloader(this.config, this.ui, {
            documentRef: this.doc,
          })
          : null;
        this.materialBulkDownloader?.init(this.currentSettings);

        this.textPreviewManager = root.ManabaTextPreviewManager
          ? new root.ManabaTextPreviewManager(this.config, {
            documentRef: this.doc,
            uiManager: this.ui,
          })
          : null;
        this.textPreviewManager?.init(this.#settingsWithResolvedTheme(this.currentSettings));

        this.autoLinker = root.ManabaAutoLinker
          ? new root.ManabaAutoLinker(this.config, { documentRef: this.doc })
          : null;
        this.autoLinker?.init(this.currentSettings);

        this.threadReader = root.ManabaThreadReader
          ? new root.ManabaThreadReader(this.config, this.ui)
          : null;
        this.threadReader?.init(this.currentSettings);

        this.newsReader = root.ManabaNewsReader
          ? new root.ManabaNewsReader(this.config, this.ui)
          : null;
        this.newsReader?.init(this.currentSettings);
      } catch (err) {
        if (this.doc?.documentElement?.dataset) {
          this.doc.documentElement.dataset.manabaExtNoticeReady = "true";
        }
        throw err;
      }
    }

    #settingsWithResolvedTheme(settings) {
      return {
        ...settings,
        textPreviewTheme: this.themeManager?.getResolvedTheme?.() || "light",
      };
    }

    #bindRuntimeListeners() {
      if (this.runtimeListenersBound) return;
      this.runtimeListenersBound = true;
      const api = root.BrowserApi.getRawApi();
      api?.storage?.onChanged?.addListener((changes, areaName) => {
        if (areaName !== "local") return;
        const key = this.config.storageKeys.settings;
        if (changes[key]?.newValue) {
          const updated = { ...this.config.defaults, ...changes[key].newValue };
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
      });
    }

    #waitForDomReady() {
      const doc = this.doc;
      if (!doc || doc.readyState !== "loading") {
        return Promise.resolve();
      }
      return new Promise((resolve) => {
        doc.addEventListener("DOMContentLoaded", () => resolve(), { once: true });
      });
    }

    #handleBackgroundKeyStatus(message) {
      if (message.ok) {
        const tpl = message.source === "endpoint"
          ? this.config.ui.keyConvertedEndpointNotice
          : message.source === "iwork-renderer"
          ? (this.config.ui.keyConvertedIworkNotice || this.config.ui.keyConvertedEmbeddedNotice)
          : this.config.ui.keyConvertedEmbeddedNotice;
        this.ui.showFormattedToast(tpl, { filename: message.filename }, "info");
      } else {
        this.ui.showFormattedToast(
          this.config.ui.keyConvertUnsupportedNotice,
          { filename: message.filename },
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

  root.ManabaContentApp = ManabaContentApp;
})();
