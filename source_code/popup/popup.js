// popup/popup.js — 拡張機能ポップアップ設定画面のコントローラ (OOP / data-* 制御)

(() => {
  const root = globalThis.ManabaExt ?? (globalThis.ManabaExt = {});

  /**
   * ポップアップ設定 UI の初期化と永続化を担うクラス
   */
  class PopupController {
    /**
     * @param {{ documentRef?: Document }} [options]
     */
    constructor(options = {}) {
      this.doc = options.documentRef || globalThis.document;
      this.config = null;
      this.statusTimer = null;
    }

    async init() {
      this.config = await root.ConfigLoader.load();
      const settings = await root.ConfigLoader.getSettings(this.config);

      const titleEl = this.doc.querySelector('[data-field="title"]');
      const subtitleEl = this.doc.querySelector('[data-field="subtitle"]');
      if (titleEl) titleEl.textContent = this.config.popup.title;
      if (subtitleEl) subtitleEl.textContent = this.config.popup.subtitle;

      const form = this.doc.querySelector('[data-form="settings"]');
      if (!form) return;

      this.#applySettingsToForm(form, settings);

      form.addEventListener("change", (event) => {
        if (
          event.target?.type === "checkbox" ||
          event.target?.name === "previewOpenMode" ||
          event.target?.name === "downloadOpenMode"
        ) {
          this.#saveToggles(form).catch((err) => {
            this.showStatus(err instanceof Error ? err.message : String(err), "error");
          });
        }
      });

      form.addEventListener("submit", (event) => {
        event.preventDefault();
        this.#saveEndpointUrl(form).catch((err) => {
          this.showStatus(err instanceof Error ? err.message : String(err), "error");
        });
      });

      const clearBtn = form.querySelector('[data-action="clear-url"]');
      clearBtn?.addEventListener("click", () => {
        const urlInput = form.elements.namedItem("converterEndpointUrl");
        if (urlInput) {
          urlInput.value = "";
        }
        this.#saveEndpointUrl(form, this.config.popup.clearedStatus).catch((err) => {
          this.showStatus(err instanceof Error ? err.message : String(err), "error");
        });
      });
    }

    #applySettingsToForm(form, settings) {
      const renameInput = form.elements.namedItem("renameFeatureEnabled");
      const keyPdfInput = form.elements.namedItem("alwaysConvertKeyToPdf");
      const fallbackInput = form.elements.namedItem("keepOriginalKeyOnFail");
      const multiPreviewInput = form.elements.namedItem("multiPreviewEnabled");
      const previewOpenMode = settings.previewOpenMode === "popup" ? "popup" : "tab";
      const pdfPreviewInput = form.elements.namedItem("pdfPreviewEnabled");
      const downloadOpenMode = ["background-tab", "silent", "default"].includes(
          settings.downloadOpenMode,
        )
        ? settings.downloadOpenMode
        : "background-tab";
      const noticeHideInput = form.elements.namedItem("noticeHideEnabled");
      const threadBulkReadInput = form.elements.namedItem("threadBulkReadEnabled");
      const newsBulkReadInput = form.elements.namedItem("newsBulkReadEnabled");
      const endpointInput = form.elements.namedItem("converterEndpointUrl");

      if (renameInput) renameInput.checked = Boolean(settings.renameFeatureEnabled);
      if (keyPdfInput) keyPdfInput.checked = Boolean(settings.alwaysConvertKeyToPdf);
      if (fallbackInput) fallbackInput.checked = Boolean(settings.keepOriginalKeyOnFail);
      if (multiPreviewInput) {
        multiPreviewInput.checked = Boolean(settings.multiPreviewEnabled ?? true);
      }
      if (pdfPreviewInput) {
        pdfPreviewInput.checked = Boolean(settings.pdfPreviewEnabled ?? true);
      }
      if (noticeHideInput) {
        noticeHideInput.checked = Boolean(settings.noticeHideEnabled ?? true);
      }
      if (threadBulkReadInput) {
        threadBulkReadInput.checked = Boolean(settings.threadBulkReadEnabled ?? true);
      }
      if (newsBulkReadInput) {
        newsBulkReadInput.checked = Boolean(settings.newsBulkReadEnabled ?? true);
      }
      const previewModeInputs = form.querySelectorAll?.('input[name="previewOpenMode"]') || [];
      for (const input of previewModeInputs) {
        input.checked = input.value === previewOpenMode;
      }
      const downloadModeInputs = form.querySelectorAll?.('input[name="downloadOpenMode"]') || [];
      for (const input of downloadModeInputs) {
        input.checked = input.value === downloadOpenMode;
      }
      if (endpointInput) endpointInput.value = String(settings.converterEndpointUrl || "");
    }

    async #saveToggles(form) {
      const checkedMode = form.querySelector?.('input[name="previewOpenMode"]:checked');
      const checkedDownloadMode = form.querySelector?.('input[name="downloadOpenMode"]:checked');
      const downloadOpenMode = ["background-tab", "silent", "default"].includes(
          checkedDownloadMode?.value,
        )
        ? checkedDownloadMode.value
        : "background-tab";
      await root.ConfigLoader.saveSettings(this.config, {
        renameFeatureEnabled: Boolean(form.elements.namedItem("renameFeatureEnabled")?.checked),
        alwaysConvertKeyToPdf: Boolean(form.elements.namedItem("alwaysConvertKeyToPdf")?.checked),
        keepOriginalKeyOnFail: Boolean(form.elements.namedItem("keepOriginalKeyOnFail")?.checked),
        multiPreviewEnabled: Boolean(form.elements.namedItem("multiPreviewEnabled")?.checked),
        previewOpenMode: checkedMode?.value === "popup" ? "popup" : "tab",
        pdfPreviewEnabled: Boolean(form.elements.namedItem("pdfPreviewEnabled")?.checked),
        downloadOpenMode,
        noticeHideEnabled: Boolean(form.elements.namedItem("noticeHideEnabled")?.checked),
        threadBulkReadEnabled: Boolean(form.elements.namedItem("threadBulkReadEnabled")?.checked),
        newsBulkReadEnabled: Boolean(form.elements.namedItem("newsBulkReadEnabled")?.checked),
      });
      this.showStatus(this.config.popup.savedStatus, "info");
    }

    async #saveEndpointUrl(form, customMessage = null) {
      const endpointInput = form.elements.namedItem("converterEndpointUrl");
      const rawUrl = String(endpointInput?.value || "").trim();

      if (!root.KeynoteConverter.isValidEndpointUrl(rawUrl)) {
        this.showStatus(this.config.popup.invalidUrlStatus, "error");
        return;
      }

      await root.ConfigLoader.saveSettings(this.config, {
        converterEndpointUrl: rawUrl,
      });
      this.showStatus(customMessage || this.config.popup.savedStatus, "info");
    }

    showStatus(message, tone = "info") {
      const statusEl = this.doc.querySelector('[data-field="status"]');
      if (!statusEl) return;
      statusEl.textContent = message;
      statusEl.dataset.tone = tone;
      statusEl.dataset.state = "visible";

      if (this.statusTimer) {
        globalThis.clearTimeout(this.statusTimer);
      }
      this.statusTimer = globalThis.setTimeout(() => {
        statusEl.dataset.state = "idle";
      }, 2500);
    }
  }

  if (typeof globalThis.document !== "undefined" && !globalThis.__MANABA_EXT_TEST__) {
    const controller = new PopupController();
    controller.init().catch((err) => {
      console.error("[manaba-ext] Popup initialization failed:", err);
    });
  }

  root.PopupController = PopupController;
})();
