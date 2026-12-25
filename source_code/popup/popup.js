// popup/popup.js — 拡張機能ポップアップ設定画面のコントローラ (OOP / data-* 制御)

(() => {
  const root = globalThis.ManabaExt ?? (globalThis.ManabaExt = {});
  const DOWNLOAD_MODES = ["background-tab", "silent", "default"];
  const THEME_MODES = ["light", "dark", "system"];
  const EXTRA_TOGGLE_KEYS = [
    "homeDeadlineWidgetEnabled",
    "homeStatusDirectLinkEnabled",
    "homeTimetableEnhancementEnabled",
    "homeUnreadSummaryEnabled",
    "reportDraftAutoSaveEnabled",
    "reportCharCountEnabled",
    "reportDropRenameEnabled",
    "contentNavEnabled",
    "bulkMaterialDownloadEnabled",
    "textPreviewEnabled",
    "autoLinkUrlsEnabled",
  ];

  /**
   * ポップアップ設定 UI の初期化と永続化を担うクラス
   */
  class PopupController {
    /**
     * @param {{ documentRef?: Document, statusDurationMs?: number }} [options]
     */
    constructor(options = {}) {
      this.doc = options.documentRef || globalThis.document;
      this.statusDurationMs = options.statusDurationMs ?? 2500;
      this.config = null;
      this.statusTimer = null;
    }

    async init() {
      this.config = await root.ConfigLoader.load();
      const settings = await root.ConfigLoader.getSettings(this.config);

      const titleEl = this.doc.querySelector('[data-field="title"]');
      if (titleEl) titleEl.textContent = this.config.popup.title;
      this.#syncVersionBadge();

      const form = this.doc.querySelector('[data-form="settings"]');
      if (!form) return;

      this.#applySettingsToForm(form, settings);

      form.addEventListener("change", (event) => {
        if (
          event.target?.type === "checkbox" ||
          event.target?.name === "previewOpenMode" ||
          event.target?.name === "downloadOpenMode" ||
          event.target?.name === "themeMode"
        ) {
          this.#syncModeHints(form);
          this.#syncDependentStates(form);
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

    destroy() {
      if (this.statusTimer !== null) {
        globalThis.clearTimeout(this.statusTimer);
        this.statusTimer = null;
      }
    }

    #syncVersionBadge() {
      const badgeEl = this.doc.querySelector?.('[data-field="version"]');
      if (!badgeEl) return;
      const version = root.BrowserApi?.getRawApi?.()?.runtime?.getManifest?.()?.version;
      if (version) {
        badgeEl.textContent = `v${version}`;
        badgeEl.dataset.state = "visible";
      } else {
        badgeEl.textContent = "";
        badgeEl.dataset.state = "hidden";
      }
    }

    #applySettingsToForm(form, settings) {
      const renameInput = form.elements.namedItem("renameFeatureEnabled");
      const keyPdfInput = form.elements.namedItem("alwaysConvertKeyToPdf");
      const fallbackInput = form.elements.namedItem("keepOriginalKeyOnFail");
      const multiPreviewInput = form.elements.namedItem("multiPreviewEnabled");
      const previewOpenMode = settings.previewOpenMode === "popup" ? "popup" : "tab";
      const pdfPreviewInput = form.elements.namedItem("pdfPreviewEnabled");
      const downloadOpenMode = DOWNLOAD_MODES.includes(settings.downloadOpenMode)
        ? settings.downloadOpenMode
        : "background-tab";
      const noticeHideInput = form.elements.namedItem("noticeHideEnabled");
      const threadBulkReadInput = form.elements.namedItem("threadBulkReadEnabled");
      const newsBulkReadInput = form.elements.namedItem("newsBulkReadEnabled");
      const endpointInput = form.elements.namedItem("converterEndpointUrl");
      const themeMode = THEME_MODES.includes(settings.themeMode) ? settings.themeMode : "light";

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
      for (const key of EXTRA_TOGGLE_KEYS) {
        const input = form.elements.namedItem(key);
        if (input) {
          input.checked = Boolean(settings[key] ?? true);
        }
      }
      const previewModeInputs = form.querySelectorAll?.('input[name="previewOpenMode"]') || [];
      for (const input of previewModeInputs) {
        input.checked = input.value === previewOpenMode;
      }
      const downloadModeInputs = form.querySelectorAll?.('input[name="downloadOpenMode"]') || [];
      for (const input of downloadModeInputs) {
        input.checked = input.value === downloadOpenMode;
      }
      const themeModeInputs = form.querySelectorAll?.('input[name="themeMode"]') || [];
      for (const input of themeModeInputs) {
        input.checked = input.value === themeMode;
      }
      const endpointUrl = String(settings.converterEndpointUrl || "");
      if (endpointInput) endpointInput.value = endpointUrl;

      this.#syncModeHints(form);
      this.#syncDependentStates(form);
      this.#syncEndpointBadge(form, endpointUrl);
    }

    #syncModeHints(form) {
      const modeHints = this.config?.popup?.modeHints || {};
      const groups = [
        {
          name: "downloadOpenMode",
          fallback: "background-tab",
          valid: DOWNLOAD_MODES,
        },
        {
          name: "previewOpenMode",
          fallback: "tab",
          valid: ["tab", "popup"],
        },
        {
          name: "themeMode",
          fallback: "light",
          valid: THEME_MODES,
        },
      ];

      for (const { name, fallback, valid } of groups) {
        const hints = modeHints[name] || {};
        const checkedInput = form.querySelector?.(`input[name="${name}"]:checked`);
        const selectedValue = valid.includes(checkedInput?.value) ? checkedInput.value : fallback;

        const hintEl = form.querySelector?.(`[data-mode-hint="${name}"]`);
        if (hintEl) {
          hintEl.textContent = hints[selectedValue] || "";
        }

        const inputs = form.querySelectorAll?.(`input[name="${name}"]`) || [];
        for (const input of inputs) {
          const optionLabel = input.closest?.("label") || input.parentElement;
          if (optionLabel && hints[input.value]) {
            optionLabel.title = hints[input.value];
          }
        }
      }
    }

    #syncDependentStates(form) {
      const dependents = form.querySelectorAll?.("[data-depends-on]") || [];
      for (const el of dependents) {
        const depName = el.dataset?.dependsOn;
        if (!depName) continue;
        const enabled = Boolean(form.elements.namedItem(depName)?.checked);
        el.dataset.dependencyState = enabled ? "active" : "inactive";
      }
    }

    #syncEndpointBadge(form, rawUrl) {
      const badgeEl = form.querySelector?.('[data-field="endpoint-badge"]') ||
        this.doc.querySelector?.('[data-field="endpoint-badge"]');
      if (!badgeEl) return;
      const configured = Boolean(String(rawUrl || "").trim());
      badgeEl.dataset.configured = configured ? "true" : "false";
      badgeEl.textContent = configured
        ? (this.config?.popup?.endpointConfiguredLabel || "")
        : (this.config?.popup?.endpointUnconfiguredLabel || "");
    }

    async #saveToggles(form) {
      const checkedMode = form.querySelector?.('input[name="previewOpenMode"]:checked');
      const checkedDownloadMode = form.querySelector?.('input[name="downloadOpenMode"]:checked');
      const downloadOpenMode = DOWNLOAD_MODES.includes(checkedDownloadMode?.value)
        ? checkedDownloadMode.value
        : "background-tab";
      const checkedThemeMode = form.querySelector?.('input[name="themeMode"]:checked');
      const themeMode = THEME_MODES.includes(checkedThemeMode?.value)
        ? checkedThemeMode.value
        : "light";
      const extraToggles = {};
      for (const key of EXTRA_TOGGLE_KEYS) {
        extraToggles[key] = Boolean(form.elements.namedItem(key)?.checked);
      }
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
        themeMode,
        ...extraToggles,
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
      this.#syncEndpointBadge(form, rawUrl);
      this.showStatus(customMessage || this.config.popup.savedStatus, "info");
    }

    showStatus(message, tone = "info") {
      const statusEl = this.doc.querySelector('[data-field="status"]');
      if (!statusEl) return;
      statusEl.textContent = message;
      statusEl.dataset.tone = tone;
      statusEl.dataset.state = "visible";

      if (this.statusTimer !== null) {
        globalThis.clearTimeout(this.statusTimer);
        this.statusTimer = null;
      }
      if (this.statusDurationMs > 0) {
        this.statusTimer = globalThis.setTimeout(() => {
          this.statusTimer = null;
          statusEl.dataset.state = "idle";
        }, this.statusDurationMs);
      }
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
