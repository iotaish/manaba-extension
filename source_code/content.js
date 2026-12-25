// content.js — manaba ページ上の統合エントリポイント

(() => {
  const root = globalThis.ManabaExt ?? (globalThis.ManabaExt = {});

  /**
   * コンテンツスクリプト全体の初期化と設定同期を管理するコントローラ
   */
  class ManabaContentApp {
    constructor() {
      this.config = null;
      this.ui = null;
      this.renamer = null;
      this.previewManager = null;
      this.noticeHider = null;
      this.threadReader = null;
      this.newsReader = null;
      this.keyDownloader = null;
      this.downloadManager = null;
    }

    async start() {
      this.config = await root.ConfigLoader.load();
      const settings = await root.ConfigLoader.getSettings(this.config);

      this.ui = new root.UiManager(this.config);
      await this.ui.init();

      this.noticeHider = root.ManabaNoticeHider
        ? new root.ManabaNoticeHider(this.config, { uiManager: this.ui })
        : null;
      if (this.noticeHider) {
        // document_start でも先行してキャッシュ読込・listedit 取得を開始する
        void this.noticeHider.init(settings).catch((err) => {
          console.error("[manaba-ext] Notice hider initialization failed:", err);
        });
      }

      // DOM 操作と MutationObserver 登録は document.body 構築後に行う
      await this.#waitForDomReady();

      this.renamer = new root.ManabaFileRenamer(this.config, this.ui);
      await this.renamer.init(settings);

      this.previewManager = root.ManabaPreviewManager
        ? new root.ManabaPreviewManager(this.config, { uiManager: this.ui })
        : null;
      this.previewManager?.init(settings);

      this.threadReader = root.ManabaThreadReader
        ? new root.ManabaThreadReader(this.config, this.ui)
        : null;
      this.threadReader?.init(settings);

      this.newsReader = root.ManabaNewsReader
        ? new root.ManabaNewsReader(this.config, this.ui)
        : null;
      this.newsReader?.init(settings);

      this.keyDownloader = new root.ManabaKeyDownloader(this.config, this.ui, {
        previewManager: this.previewManager,
      });
      this.keyDownloader.init(settings);

      this.downloadManager = root.ManabaDownloadManager
        ? new root.ManabaDownloadManager(this.config, { uiManager: this.ui })
        : null;
      this.downloadManager?.init(settings);

      const api = root.BrowserApi.getRawApi();
      api?.storage?.onChanged?.addListener((changes, areaName) => {
        if (areaName !== "local") return;
        const key = this.config.storageKeys.settings;
        if (changes[key]?.newValue) {
          const updated = { ...this.config.defaults, ...changes[key].newValue };
          this.renamer?.updateSettings(updated);
          this.previewManager?.updateSettings(updated);
          this.noticeHider?.updateSettings(updated);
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
      const doc = globalThis.document;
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
