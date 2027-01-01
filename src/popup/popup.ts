// popup/popup.ts — 拡張機能ポップアップ設定画面のコントローラ (OOP / data-* 制御)

import { BrowserApi } from "../shared/browser_api.ts";
import { ConfigLoader } from "../shared/config_loader.ts";
import { KeynoteConverter } from "../shared/key_converter.ts";
import type {
  DownloadOpenMode,
  ExtensionConfig,
  PreviewOpenMode,
  ThemeMode,
  UserSettings,
} from "../types/config.ts";

const DOWNLOAD_MODES: readonly DownloadOpenMode[] = ["background-tab", "silent", "default"];
const THEME_MODES: readonly ThemeMode[] = ["light", "dark", "system"];
const EXTRA_TOGGLE_KEYS: readonly string[] = [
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

interface ModeHintGroup {
  name: string;
  fallback: string;
  valid: readonly string[];
}

/**
 * ポップアップ設定 UI の初期化と永続化を担うクラス
 */
export class PopupController {
  doc: Document;
  statusDurationMs: number;
  config: ExtensionConfig | null;
  statusTimer: ReturnType<typeof globalThis.setTimeout> | null;

  constructor(options: { documentRef?: Document; statusDurationMs?: number } = {}) {
    this.doc = options.documentRef || globalThis.document;
    this.statusDurationMs = options.statusDurationMs ?? 2500;
    this.config = null;
    this.statusTimer = null;
  }

  async init(): Promise<void> {
    this.config = await ConfigLoader.load();
    const settings = await ConfigLoader.getSettings(this.config);

    const titleEl = this.doc.querySelector('[data-field="title"]');
    if (titleEl && this.config.popup?.title) {
      titleEl.textContent = this.config.popup.title;
    }
    this.#syncVersionBadge();

    const form = this.doc.querySelector('[data-form="settings"]') as HTMLFormElement | null;
    if (!form) return;

    this.#applySettingsToForm(form, settings);

    form.addEventListener("change", (event) => {
      const target = event.target as HTMLInputElement | null;
      if (
        target?.type === "checkbox" ||
        target?.name === "previewOpenMode" ||
        target?.name === "downloadOpenMode" ||
        target?.name === "themeMode"
      ) {
        this.#syncModeHints(form);
        this.#syncDependentStates(form);
        this.#saveToggles(form).catch((err: unknown) => {
          this.showStatus(err instanceof Error ? err.message : String(err), "error");
        });
      }
    });

    form.addEventListener("submit", (event) => {
      event.preventDefault();
      this.#saveEndpointUrl(form).catch((err: unknown) => {
        this.showStatus(err instanceof Error ? err.message : String(err), "error");
      });
    });

    const clearBtn = form.querySelector('[data-action="clear-url"]');
    clearBtn?.addEventListener("click", () => {
      const urlInput = form.elements.namedItem("converterEndpointUrl") as HTMLInputElement | null;
      if (urlInput) {
        urlInput.value = "";
      }
      this.#saveEndpointUrl(form, this.config?.popup?.clearedStatus ?? null).catch(
        (err: unknown) => {
          this.showStatus(err instanceof Error ? err.message : String(err), "error");
        },
      );
    });
  }

  destroy(): void {
    if (this.statusTimer !== null) {
      globalThis.clearTimeout(this.statusTimer);
      this.statusTimer = null;
    }
  }

  #syncVersionBadge(): void {
    const badgeEl = this.doc.querySelector?.('[data-field="version"]') as HTMLElement | null;
    if (!badgeEl) return;
    const version = BrowserApi.getRawApi()?.runtime?.getManifest?.()?.version;
    if (version) {
      badgeEl.textContent = `v${version}`;
      badgeEl.dataset.state = "visible";
    } else {
      badgeEl.textContent = "";
      badgeEl.dataset.state = "hidden";
    }
  }

  #applySettingsToForm(form: HTMLFormElement, settings: UserSettings): void {
    const renameInput = form.elements.namedItem("renameFeatureEnabled") as HTMLInputElement | null;
    const keyPdfInput = form.elements.namedItem("alwaysConvertKeyToPdf") as HTMLInputElement | null;
    const fallbackInput = form.elements.namedItem(
      "keepOriginalKeyOnFail",
    ) as HTMLInputElement | null;
    const multiPreviewInput = form.elements.namedItem(
      "multiPreviewEnabled",
    ) as HTMLInputElement | null;
    const previewOpenMode: PreviewOpenMode = settings.previewOpenMode === "popup" ? "popup" : "tab";
    const pdfPreviewInput = form.elements.namedItem("pdfPreviewEnabled") as HTMLInputElement | null;
    const downloadOpenMode: DownloadOpenMode = DOWNLOAD_MODES.includes(settings.downloadOpenMode)
      ? settings.downloadOpenMode
      : "background-tab";
    const noticeHideInput = form.elements.namedItem("noticeHideEnabled") as HTMLInputElement | null;
    const threadBulkReadInput = form.elements.namedItem(
      "threadBulkReadEnabled",
    ) as HTMLInputElement | null;
    const newsBulkReadInput = form.elements.namedItem(
      "newsBulkReadEnabled",
    ) as HTMLInputElement | null;
    const endpointInput = form.elements.namedItem(
      "converterEndpointUrl",
    ) as HTMLInputElement | null;
    const themeMode: ThemeMode = THEME_MODES.includes(settings.themeMode)
      ? settings.themeMode
      : "light";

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
      const input = form.elements.namedItem(key) as HTMLInputElement | null;
      if (input) {
        input.checked = Boolean(settings[key] ?? true);
      }
    }
    const previewModeInputs = Array.from(
      form.querySelectorAll?.('input[name="previewOpenMode"]') || [],
    ) as HTMLInputElement[];
    for (const input of previewModeInputs) {
      input.checked = input.value === previewOpenMode;
    }
    const downloadModeInputs = Array.from(
      form.querySelectorAll?.('input[name="downloadOpenMode"]') || [],
    ) as HTMLInputElement[];
    for (const input of downloadModeInputs) {
      input.checked = input.value === downloadOpenMode;
    }
    const themeModeInputs = Array.from(
      form.querySelectorAll?.('input[name="themeMode"]') || [],
    ) as HTMLInputElement[];
    for (const input of themeModeInputs) {
      input.checked = input.value === themeMode;
    }
    const endpointUrl = String(settings.converterEndpointUrl || "");
    if (endpointInput) endpointInput.value = endpointUrl;

    this.#syncModeHints(form);
    this.#syncDependentStates(form);
    this.#syncEndpointBadge(form, endpointUrl);
  }

  #syncModeHints(form: HTMLFormElement): void {
    const modeHints = this.config?.popup?.modeHints || {};
    const groups: ModeHintGroup[] = [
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
      const checkedInput = form.querySelector?.(
        `input[name="${name}"]:checked`,
      ) as HTMLInputElement | null;
      const selectedValue =
        checkedInput && valid.includes(checkedInput.value) ? checkedInput.value : fallback;

      const hintEl = form.querySelector?.(`[data-mode-hint="${name}"]`);
      if (hintEl) {
        hintEl.textContent = hints[selectedValue] || "";
      }

      const inputs = Array.from(
        form.querySelectorAll?.(`input[name="${name}"]`) || [],
      ) as HTMLInputElement[];
      for (const input of inputs) {
        const optionLabel = (input.closest?.("label") || input.parentElement) as HTMLElement | null;
        if (optionLabel && hints[input.value]) {
          optionLabel.title = hints[input.value] || "";
        }
      }
    }
  }

  #syncDependentStates(form: HTMLFormElement): void {
    const dependents = Array.from(
      form.querySelectorAll?.("[data-depends-on]") || [],
    ) as HTMLElement[];
    for (const el of dependents) {
      const depName = el.dataset?.dependsOn;
      if (!depName) continue;
      const enabled = Boolean(
        (form.elements.namedItem(depName) as HTMLInputElement | null)?.checked,
      );
      el.dataset.dependencyState = enabled ? "active" : "inactive";
    }
  }

  #syncEndpointBadge(form: HTMLFormElement, rawUrl: string): void {
    const badgeEl = (form.querySelector?.('[data-field="endpoint-badge"]') ||
      this.doc.querySelector?.('[data-field="endpoint-badge"]')) as HTMLElement | null;
    if (!badgeEl) return;
    const configured = Boolean(String(rawUrl || "").trim());
    badgeEl.dataset.configured = configured ? "true" : "false";
    badgeEl.textContent = configured
      ? this.config?.popup?.endpointConfiguredLabel || ""
      : this.config?.popup?.endpointUnconfiguredLabel || "";
  }

  async #saveToggles(form: HTMLFormElement): Promise<void> {
    if (!this.config) return;
    const checkedMode = form.querySelector?.(
      'input[name="previewOpenMode"]:checked',
    ) as HTMLInputElement | null;
    const checkedDownloadMode = form.querySelector?.(
      'input[name="downloadOpenMode"]:checked',
    ) as HTMLInputElement | null;
    const downloadOpenMode: DownloadOpenMode = DOWNLOAD_MODES.includes(
      checkedDownloadMode?.value as DownloadOpenMode,
    )
      ? (checkedDownloadMode?.value as DownloadOpenMode)
      : "background-tab";
    const checkedThemeMode = form.querySelector?.(
      'input[name="themeMode"]:checked',
    ) as HTMLInputElement | null;
    const themeMode: ThemeMode = THEME_MODES.includes(checkedThemeMode?.value as ThemeMode)
      ? (checkedThemeMode?.value as ThemeMode)
      : "light";
    const extraToggles: Record<string, boolean> = {};
    for (const key of EXTRA_TOGGLE_KEYS) {
      extraToggles[key] = Boolean(
        (form.elements.namedItem(key) as HTMLInputElement | null)?.checked,
      );
    }
    await ConfigLoader.saveSettings(this.config, {
      renameFeatureEnabled: Boolean(
        (form.elements.namedItem("renameFeatureEnabled") as HTMLInputElement | null)?.checked,
      ),
      alwaysConvertKeyToPdf: Boolean(
        (form.elements.namedItem("alwaysConvertKeyToPdf") as HTMLInputElement | null)?.checked,
      ),
      keepOriginalKeyOnFail: Boolean(
        (form.elements.namedItem("keepOriginalKeyOnFail") as HTMLInputElement | null)?.checked,
      ),
      multiPreviewEnabled: Boolean(
        (form.elements.namedItem("multiPreviewEnabled") as HTMLInputElement | null)?.checked,
      ),
      previewOpenMode: checkedMode?.value === "popup" ? "popup" : "tab",
      pdfPreviewEnabled: Boolean(
        (form.elements.namedItem("pdfPreviewEnabled") as HTMLInputElement | null)?.checked,
      ),
      downloadOpenMode,
      noticeHideEnabled: Boolean(
        (form.elements.namedItem("noticeHideEnabled") as HTMLInputElement | null)?.checked,
      ),
      threadBulkReadEnabled: Boolean(
        (form.elements.namedItem("threadBulkReadEnabled") as HTMLInputElement | null)?.checked,
      ),
      newsBulkReadEnabled: Boolean(
        (form.elements.namedItem("newsBulkReadEnabled") as HTMLInputElement | null)?.checked,
      ),
      themeMode,
      ...extraToggles,
    });
    this.showStatus(this.config.popup?.savedStatus || "", "info");
  }

  async #saveEndpointUrl(
    form: HTMLFormElement,
    customMessage: string | null = null,
  ): Promise<void> {
    if (!this.config) return;
    const endpointInput = form.elements.namedItem(
      "converterEndpointUrl",
    ) as HTMLInputElement | null;
    const rawUrl = String(endpointInput?.value || "").trim();

    if (!KeynoteConverter.isValidEndpointUrl(rawUrl)) {
      this.showStatus(this.config.popup?.invalidUrlStatus || "", "error");
      return;
    }

    await ConfigLoader.saveSettings(this.config, {
      converterEndpointUrl: rawUrl,
    });
    this.#syncEndpointBadge(form, rawUrl);
    this.showStatus(customMessage || this.config.popup?.savedStatus || "", "info");
  }

  showStatus(message: string, tone: "info" | "error" = "info"): void {
    const statusEl = this.doc.querySelector('[data-field="status"]') as HTMLElement | null;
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
