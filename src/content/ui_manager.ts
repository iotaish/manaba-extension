// content/ui_manager.ts — <template> と <dialog> に基づくコンテント UI 管理 (OOP / data-* 制御)

import { BrowserApi } from "../shared/browser_api.ts";
import { FilenameUtils } from "../shared/filename_utils.ts";
import { NameValidator } from "../shared/name_validator.ts";
import {
  type RenamePreset,
  RenamePresets,
  type RenameTemplateContext,
} from "../shared/rename_presets.ts";
import type { ExtensionConfig } from "../types/config.ts";

export type ToastTone = "info" | "warning" | "error";

export interface UiManagerOptions {
  documentRef?: Document;
  fetchImpl?: (input: string | URL | Request, init?: RequestInit) => Promise<Response>;
  templatesRoot?: Document | Element;
}

export interface PromptRenameOptions {
  expectedExtensions?: string[];
  context?: RenameTemplateContext;
  presets?: RenamePreset[];
  history?: string[];
}

export interface PromptRenameResult {
  index: number;
  newFilename: string;
  sanitizedChanged: boolean;
  pattern?: string;
}

function getUiString(config: ExtensionConfig, key: string, fallback = ""): string {
  const value = config.ui?.[key];
  return typeof value === "string" ? value : fallback;
}

/**
 * テンプレートの読み込み、バリデーション付きリネームダイアログ、確認ダイアログ、トースト通知を担う UI マネージャ
 */
export class UiManager {
  config: ExtensionConfig;
  doc: Document;
  fetchImpl: ((input: string | URL | Request, init?: RequestInit) => Promise<Response>) | undefined;
  templatesRoot: Document | Element | null;
  toastRegion: HTMLElement | null;

  constructor(config: ExtensionConfig, options: UiManagerOptions = {}) {
    this.config = config;
    this.doc = options.documentRef || globalThis.document;
    this.fetchImpl = options.fetchImpl || globalThis.fetch?.bind(globalThis);
    this.templatesRoot = options.templatesRoot || null;
    this.toastRegion = null;
  }

  async init(): Promise<void> {
    if (this.templatesRoot) return;
    if (typeof this.fetchImpl !== "function") {
      throw new Error("fetch is not available");
    }
    const uiUrl = BrowserApi.getRuntimeUrl("content/ui.html");
    const response = await this.fetchImpl(uiUrl);
    if (!response.ok) {
      throw new Error(`Failed to load content/ui.html (${response.status})`);
    }
    const html = await response.text();
    const parser = new DOMParser();
    this.templatesRoot = parser.parseFromString(html, "text/html");
  }

  #cloneTemplate<T extends HTMLElement = HTMLElement>(templateSelector: string): T {
    const tpl = this.templatesRoot?.querySelector(templateSelector) as HTMLTemplateElement | null;
    if (!tpl?.content?.firstElementChild) {
      throw new Error(`Template not found: ${templateSelector}`);
    }
    return tpl.content.firstElementChild.cloneNode(true) as T;
  }

  /**
   * リネームボタン要素を生成する
   */
  createRenameButton(label?: string, title?: string): HTMLButtonElement {
    const btn = this.#cloneTemplate<HTMLButtonElement>("template.manaba-ext-rename-button-tpl");
    btn.textContent = label || getUiString(this.config, "renameButtonLabel");
    btn.title = title || getUiString(this.config, "renameButtonTitle");
    return btn;
  }

  /**
   * .key 事前 PDF 変換プレビューボタン要素を生成する
   */
  createPreviewButton(label?: string, title?: string): HTMLButtonElement {
    const btn = this.#cloneTemplate<HTMLButtonElement>("template.manaba-ext-preview-button-tpl");
    btn.textContent = label || getUiString(this.config, "keyPreviewLoadingLabel", "PDF準備中…");
    btn.title = title || getUiString(this.config, "keyPreviewLoadingTitle");
    return btn;
  }

  /**
   * 未読スレッド一括既読ボタン要素を生成する
   */
  createThreadReadButton(label?: string, title?: string): HTMLButtonElement {
    const btn = this.#cloneTemplate<HTMLButtonElement>(
      "template.manaba-ext-thread-read-button-tpl",
    );
    btn.textContent =
      label || getUiString(this.config, "threadBulkReadButtonLabel", "未読スレッドをすべて既読");
    btn.title = title || getUiString(this.config, "threadBulkReadButtonTitle");
    return btn;
  }

  /**
   * 未読ニュース（アナウンス）一括既読ボタン要素を生成する
   */
  createNewsReadButton(label?: string, title?: string): HTMLButtonElement {
    const btn = this.#cloneTemplate<HTMLButtonElement>("template.manaba-ext-news-read-button-tpl");
    btn.textContent =
      label || getUiString(this.config, "newsBulkReadButtonLabel", "未読ニュースをすべて既読");
    btn.title = title || getUiString(this.config, "newsBulkReadButtonTitle");
    return btn;
  }

  /**
   * トースト通知を表示する
   */
  showToast(message: string, tone: ToastTone = "info", durationMs = 4500): void {
    if (!this.doc?.body) return;
    if (!this.toastRegion || !this.doc.body.contains(this.toastRegion)) {
      this.toastRegion = this.#cloneTemplate<HTMLElement>("template.manaba-ext-toast-region-tpl");
      this.doc.body.appendChild(this.toastRegion);
    }

    const toast = this.#cloneTemplate<HTMLElement>("template.manaba-ext-toast-tpl");
    toast.dataset.tone = tone;
    toast.dataset.state = "open";
    const textNode = toast.querySelector('[data-manaba-ext-field="message"]');
    if (textNode) {
      textNode.textContent = message;
    }
    this.toastRegion.appendChild(toast);

    if (durationMs > 0) {
      globalThis.setTimeout(() => {
        toast.dataset.state = "closing";
        globalThis.setTimeout(() => {
          toast.remove();
        }, 220);
      }, durationMs);
    }
  }

  /**
   * メッセージテンプレート内のプレースホルダを置換してトースト表示する
   */
  showFormattedToast(
    templateText: string | undefined,
    vars: Record<string, string | number> = {},
    tone: ToastTone = "info",
  ): void {
    let text = String(templateText || "");
    for (const [key, value] of Object.entries(vars)) {
      text = text.replaceAll(`{${key}}`, String(value ?? ""));
    }
    this.showToast(text, tone);
  }

  /**
   * リネームダイアログを開き、リアルタイムバリデーションと確定されたファイル名を返す
   */
  promptRename(
    filenames: string[],
    options: PromptRenameOptions = {},
  ): Promise<PromptRenameResult | null> {
    if (!Array.isArray(filenames) || filenames.length === 0) {
      return Promise.resolve(null);
    }

    const dialog = this.#cloneTemplate<HTMLDialogElement>("template.manaba-ext-dialog-tpl");
    const form = dialog.querySelector("form");
    const titleEl = dialog.querySelector<HTMLElement>('[data-manaba-ext-field="title"]');
    const descEl = dialog.querySelector<HTMLElement>('[data-manaba-ext-field="description"]');
    const pickerRow = dialog.querySelector<HTMLElement>("[data-manaba-ext-picker-row]");
    const pickerLabelEl = dialog.querySelector<HTMLElement>(
      '[data-manaba-ext-field="picker-label"]',
    );
    const pickerEl = dialog.querySelector<HTMLSelectElement>(
      '[data-manaba-ext-field="file-picker"]',
    );
    const inputLabelEl = dialog.querySelector<HTMLElement>('[data-manaba-ext-field="input-label"]');
    const inputEl = dialog.querySelector<HTMLInputElement>(
      '[data-manaba-ext-field="filename-input"]',
    );
    const presetsEl = dialog.querySelector<HTMLElement>('[data-manaba-ext-field="presets"]');
    const warningsEl = dialog.querySelector<HTMLElement>('[data-manaba-ext-field="warnings"]');
    const errorEl = dialog.querySelector<HTMLElement>('[data-manaba-ext-field="error"]');
    const cancelBtn = dialog.querySelector<HTMLButtonElement>('[data-manaba-ext-action="cancel"]');
    const confirmBtn = dialog.querySelector<HTMLButtonElement>(
      '[data-manaba-ext-action="confirm"]',
    );

    if (
      !form ||
      !titleEl ||
      !descEl ||
      !pickerRow ||
      !pickerLabelEl ||
      !pickerEl ||
      !inputLabelEl ||
      !inputEl ||
      !errorEl ||
      !cancelBtn ||
      !confirmBtn
    ) {
      throw new Error("Rename dialog template is missing required elements");
    }

    titleEl.textContent = getUiString(this.config, "dialogTitle");
    descEl.textContent = getUiString(this.config, "dialogDescription");
    pickerLabelEl.textContent = getUiString(this.config, "multiFilePickerLabel");
    inputLabelEl.textContent = getUiString(this.config, "dialogInputLabel");
    cancelBtn.textContent = getUiString(this.config, "dialogCancelLabel");
    confirmBtn.textContent = getUiString(this.config, "dialogConfirmLabel");

    const expectedExts = Array.isArray(options?.expectedExtensions)
      ? options.expectedExtensions
      : [];
    let selectedPattern: string | null = null;

    const renderWarnings = (originalName: string) => {
      if (!warningsEl) return null;
      const validation = NameValidator.validate(
        inputEl.value,
        originalName,
        this.config.ui?.validation || {},
      );
      const warningMessages = [...validation.warnings];
      if (expectedExts.length > 0) {
        const mismatchInfo = RenamePresets.checkExtensionMismatch(inputEl.value, expectedExts);
        if (mismatchInfo?.mismatch) {
          const tpl =
            this.config.ui?.validation?.expectedExtensionMismatchWarning ||
            "課題の指定形式（{expected}）と異なる拡張子（{current}）です。";
          const msg = tpl
            .replaceAll("{expected}", mismatchInfo.expectedExts.join(" / "))
            .replaceAll("{current}", mismatchInfo.currentExt || "なし");
          warningMessages.push(msg);
        }
      }
      warningsEl.replaceChildren();
      if (warningMessages.length > 0) {
        for (const msg of warningMessages) {
          const li = this.#cloneTemplate<HTMLLIElement>("template.manaba-ext-warning-item-tpl");
          li.textContent = msg;
          warningsEl.appendChild(li);
        }
        warningsEl.dataset.state = "visible";
      } else {
        warningsEl.dataset.state = "hidden";
      }
      return validation;
    };

    const getCurrentOriginalName = (): string => {
      const idx = filenames.length > 1 ? Number(pickerEl.value) || 0 : 0;
      return filenames[idx];
    };

    const presets = Array.isArray(options?.presets) ? options.presets : [];
    const history = Array.isArray(options?.history) ? options.history : [];
    if (presetsEl && (presets.length > 0 || history.length > 0)) {
      presetsEl.replaceChildren();
      const addChip = (label: string, pattern: string, isPreset: boolean) => {
        const item = this.#cloneTemplate<HTMLLIElement>("template.manaba-ext-preset-chip-tpl");
        const btn = item.querySelector<HTMLButtonElement>("[data-manaba-ext-preset-chip]");
        if (!btn) return;
        btn.textContent = label;
        btn.title = pattern;
        btn.addEventListener("click", () => {
          const baseName = getCurrentOriginalName();
          const split = FilenameUtils.splitExtension(baseName);
          const nextValue = isPreset
            ? RenamePresets.expandTemplate(pattern, {
                ...(options.context || {}),
                stem: split.stem,
                ext: split.ext,
              })
            : pattern;
          inputEl.value = nextValue;
          selectedPattern = pattern;
          errorEl.dataset.state = "hidden";
          inputEl.focus();
          renderWarnings(baseName);
        });
        presetsEl.appendChild(item);
      };
      for (const preset of presets) {
        if (preset?.pattern) {
          addChip(preset.label || preset.pattern, preset.pattern, true);
        }
      }
      for (const entry of history) {
        if (typeof entry === "string" && entry.trim()) {
          addChip(entry, entry, false);
        }
      }
      presetsEl.dataset.state = presetsEl.childNodes?.length > 0 ? "visible" : "hidden";
    } else if (presetsEl) {
      presetsEl.dataset.state = "hidden";
    }

    const selectInitialStem = (name: string) => {
      inputEl.value = name;
      const { stem } = FilenameUtils.splitExtension(name);
      inputEl.focus();
      if (typeof inputEl.setSelectionRange === "function") {
        inputEl.setSelectionRange(0, stem.length || name.length);
      }
      renderWarnings(name);
    };

    if (filenames.length > 1) {
      pickerRow.dataset.state = "visible";
      filenames.forEach((name, idx) => {
        const opt = this.doc.createElement("option");
        opt.value = String(idx);
        opt.textContent = name;
        pickerEl.appendChild(opt);
      });
      pickerEl.addEventListener("change", () => {
        selectInitialStem(getCurrentOriginalName());
      });
    } else {
      pickerRow.dataset.state = "hidden";
    }

    inputEl.addEventListener("input", () => {
      errorEl.dataset.state = "hidden";
      renderWarnings(getCurrentOriginalName());
    });

    this.doc.body.appendChild(dialog);

    return new Promise<PromptRenameResult | null>((resolve) => {
      let resolved = false;
      const cleanup = (result: PromptRenameResult | null) => {
        if (resolved) return;
        resolved = true;
        dialog.remove();
        resolve(result);
      };

      cancelBtn.addEventListener("click", () => {
        if (typeof dialog.close === "function") {
          dialog.close("cancel");
        }
        cleanup(null);
      });

      dialog.addEventListener("cancel", (event) => {
        event.preventDefault();
        if (typeof dialog.close === "function") {
          dialog.close("cancel");
        }
        cleanup(null);
      });

      form.addEventListener("submit", (event) => {
        event.preventDefault();
        const selectedIndex = filenames.length > 1 ? Number(pickerEl.value) || 0 : 0;
        const originalName = filenames[selectedIndex];
        const validation = NameValidator.validate(
          inputEl.value,
          originalName,
          this.config.ui?.validation || {},
        );

        if (!validation.valid || !validation.sanitized) {
          errorEl.textContent =
            validation.errors[0] || getUiString(this.config, "dialogEmptyError");
          errorEl.dataset.state = "visible";
          inputEl.focus();
          return;
        }

        if (typeof dialog.close === "function") {
          dialog.close("confirm");
        }
        const payload: PromptRenameResult = {
          index: selectedIndex,
          newFilename: validation.sanitized,
          sanitizedChanged: validation.changed,
        };
        if (selectedPattern !== null) {
          payload.pattern = selectedPattern;
        }
        cleanup(payload);
      });

      if (typeof dialog.showModal === "function") {
        dialog.showModal();
      } else {
        dialog.setAttribute("open", "true");
      }
      selectInitialStem(filenames[0]);
    });
  }

  /**
   * <dialog> による確認モーダルを表示する
   */
  confirmAction(title: string, message: string, confirmLabel?: string): Promise<boolean> {
    const dialog = this.#cloneTemplate<HTMLDialogElement>("template.manaba-ext-confirm-dialog-tpl");
    const form = dialog.querySelector("form");
    const titleEl = dialog.querySelector<HTMLElement>('[data-manaba-ext-field="title"]');
    const messageEl = dialog.querySelector<HTMLElement>('[data-manaba-ext-field="message"]');
    const cancelBtn = dialog.querySelector<HTMLButtonElement>('[data-manaba-ext-action="cancel"]');
    const confirmBtn = dialog.querySelector<HTMLButtonElement>(
      '[data-manaba-ext-action="confirm"]',
    );

    if (!form || !titleEl || !messageEl || !cancelBtn || !confirmBtn) {
      throw new Error("Confirm dialog template is missing required elements");
    }

    titleEl.textContent = title;
    messageEl.textContent = message;
    cancelBtn.textContent = getUiString(this.config, "dialogCancelLabel");
    confirmBtn.textContent = confirmLabel || getUiString(this.config, "dialogConfirmLabel");

    this.doc.body.appendChild(dialog);

    return new Promise<boolean>((resolve) => {
      let resolved = false;
      const finish = (value: boolean) => {
        if (resolved) return;
        resolved = true;
        dialog.remove();
        resolve(value);
      };

      cancelBtn.addEventListener("click", () => {
        if (typeof dialog.close === "function") dialog.close("cancel");
        finish(false);
      });
      dialog.addEventListener("cancel", (event) => {
        event.preventDefault();
        if (typeof dialog.close === "function") dialog.close("cancel");
        finish(false);
      });
      form.addEventListener("submit", (event) => {
        event.preventDefault();
        if (typeof dialog.close === "function") dialog.close("confirm");
        finish(true);
      });

      if (typeof dialog.showModal === "function") {
        dialog.showModal();
      } else {
        dialog.setAttribute("open", "true");
      }
    });
  }
}
