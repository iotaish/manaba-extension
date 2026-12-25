// content/ui_manager.js — <template> と <dialog> に基づくコンテント UI 管理 (OOP / data-* 制御)

(() => {
  const root = globalThis.ManabaExt ?? (globalThis.ManabaExt = {});

  /**
   * テンプレートの読み込み、バリデーション付きリネームダイアログ、確認ダイアログ、トースト通知を担う UI マネージャ
   */
  class UiManager {
    /**
     * @param {object} config
     * @param {{ documentRef?: Document, fetchImpl?: typeof fetch, templatesRoot?: Document | Element }} [options]
     */
    constructor(config, options = {}) {
      this.config = config;
      this.doc = options.documentRef || globalThis.document;
      this.fetchImpl = options.fetchImpl || globalThis.fetch?.bind(globalThis);
      this.templatesRoot = options.templatesRoot || null;
      this.toastRegion = null;
    }

    async init() {
      if (this.templatesRoot) return;
      const uiUrl = root.BrowserApi.getRuntimeUrl("content/ui.html");
      const response = await this.fetchImpl(uiUrl);
      if (!response.ok) {
        throw new Error(`Failed to load content/ui.html (${response.status})`);
      }
      const html = await response.text();
      const parser = new DOMParser();
      this.templatesRoot = parser.parseFromString(html, "text/html");
    }

    #cloneTemplate(templateSelector) {
      const tpl = this.templatesRoot?.querySelector(templateSelector);
      if (!tpl?.content) {
        throw new Error(`Template not found: ${templateSelector}`);
      }
      return tpl.content.firstElementChild.cloneNode(true);
    }

    /**
     * リネームボタン要素を生成する
     * @param {string} [label]
     * @param {string} [title]
     * @returns {HTMLButtonElement}
     */
    createRenameButton(label, title) {
      const btn = this.#cloneTemplate("template.manaba-ext-rename-button-tpl");
      btn.textContent = label || this.config.ui.renameButtonLabel;
      btn.title = title || this.config.ui.renameButtonTitle;
      return btn;
    }

    /**
     * .key 事前 PDF 変換プレビューボタン要素を生成する
     * @param {string} [label]
     * @param {string} [title]
     * @returns {HTMLButtonElement}
     */
    createPreviewButton(label, title) {
      const btn = this.#cloneTemplate("template.manaba-ext-preview-button-tpl");
      btn.textContent = label || this.config.ui.keyPreviewLoadingLabel || "PDF準備中…";
      btn.title = title || this.config.ui.keyPreviewLoadingTitle || "";
      return btn;
    }

    /**
     * 未読スレッド一括既読ボタン要素を生成する
     * @param {string} [label]
     * @param {string} [title]
     * @returns {HTMLButtonElement}
     */
    createThreadReadButton(label, title) {
      const btn = this.#cloneTemplate("template.manaba-ext-thread-read-button-tpl");
      btn.textContent = label || this.config.ui.threadBulkReadButtonLabel ||
        "未読スレッドをすべて既読";
      btn.title = title || this.config.ui.threadBulkReadButtonTitle || "";
      return btn;
    }

    /**
     * 未読ニュース（アナウンス）一括既読ボタン要素を生成する
     * @param {string} [label]
     * @param {string} [title]
     * @returns {HTMLButtonElement}
     */
    createNewsReadButton(label, title) {
      const btn = this.#cloneTemplate("template.manaba-ext-news-read-button-tpl");
      btn.textContent = label || this.config.ui.newsBulkReadButtonLabel ||
        "未読ニュースをすべて既読";
      btn.title = title || this.config.ui.newsBulkReadButtonTitle || "";
      return btn;
    }

    /**
     * トースト通知を表示する
     * @param {string} message
     * @param {"info" | "warning" | "error"} [tone="info"]
     * @param {number} [durationMs=4500]
     */
    showToast(message, tone = "info", durationMs = 4500) {
      if (!this.doc?.body) return;
      if (!this.toastRegion || !this.doc.body.contains(this.toastRegion)) {
        this.toastRegion = this.#cloneTemplate("template.manaba-ext-toast-region-tpl");
        this.doc.body.appendChild(this.toastRegion);
      }

      const toast = this.#cloneTemplate("template.manaba-ext-toast-tpl");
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
     * @param {string} templateText
     * @param {Record<string, string | number>} vars
     * @param {"info" | "warning" | "error"} [tone="info"]
     */
    showFormattedToast(templateText, vars = {}, tone = "info") {
      let text = String(templateText || "");
      for (const [key, value] of Object.entries(vars)) {
        text = text.replaceAll(`{${key}}`, String(value ?? ""));
      }
      this.showToast(text, tone);
    }

    /**
     * リネームダイアログを開き、リアルタイムバリデーションと確定されたファイル名を返す
     * @param {string[]} filenames
     * @param {{
     *   expectedExtensions?: string[],
     *   context?: object,
     *   presets?: Array<{ label: string, pattern: string }>,
     *   history?: string[]
     * }} [options]
     * @returns {Promise<{ index: number, newFilename: string, sanitizedChanged: boolean, pattern?: string } | null>}
     */
    promptRename(filenames, options = {}) {
      if (!Array.isArray(filenames) || filenames.length === 0) {
        return Promise.resolve(null);
      }

      const dialog = this.#cloneTemplate("template.manaba-ext-dialog-tpl");
      const form = dialog.querySelector("form");
      const titleEl = dialog.querySelector('[data-manaba-ext-field="title"]');
      const descEl = dialog.querySelector('[data-manaba-ext-field="description"]');
      const pickerRow = dialog.querySelector("[data-manaba-ext-picker-row]");
      const pickerLabelEl = dialog.querySelector('[data-manaba-ext-field="picker-label"]');
      const pickerEl = dialog.querySelector('[data-manaba-ext-field="file-picker"]');
      const inputLabelEl = dialog.querySelector('[data-manaba-ext-field="input-label"]');
      const inputEl = dialog.querySelector('[data-manaba-ext-field="filename-input"]');
      const presetsEl = dialog.querySelector('[data-manaba-ext-field="presets"]');
      const warningsEl = dialog.querySelector('[data-manaba-ext-field="warnings"]');
      const errorEl = dialog.querySelector('[data-manaba-ext-field="error"]');
      const cancelBtn = dialog.querySelector('[data-manaba-ext-action="cancel"]');
      const confirmBtn = dialog.querySelector('[data-manaba-ext-action="confirm"]');

      titleEl.textContent = this.config.ui.dialogTitle;
      descEl.textContent = this.config.ui.dialogDescription;
      pickerLabelEl.textContent = this.config.ui.multiFilePickerLabel;
      inputLabelEl.textContent = this.config.ui.dialogInputLabel;
      cancelBtn.textContent = this.config.ui.dialogCancelLabel;
      confirmBtn.textContent = this.config.ui.dialogConfirmLabel;

      const expectedExts = Array.isArray(options?.expectedExtensions)
        ? options.expectedExtensions
        : [];
      let selectedPattern = null;

      const renderWarnings = (originalName) => {
        if (!warningsEl || !root.NameValidator) return null;
        const validation = root.NameValidator.validate(
          inputEl.value,
          originalName,
          this.config.ui.validation || {},
        );
        const warningMessages = [...validation.warnings];
        if (expectedExts.length > 0 && root.RenamePresets?.checkExtensionMismatch) {
          const mismatchInfo = root.RenamePresets.checkExtensionMismatch(
            inputEl.value,
            expectedExts,
          );
          if (mismatchInfo?.mismatch) {
            const tpl = this.config.ui.validation?.expectedExtensionMismatchWarning ||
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
            const li = this.#cloneTemplate("template.manaba-ext-warning-item-tpl");
            li.textContent = msg;
            warningsEl.appendChild(li);
          }
          warningsEl.dataset.state = "visible";
        } else {
          warningsEl.dataset.state = "hidden";
        }
        return validation;
      };

      const getCurrentOriginalName = () => {
        const idx = filenames.length > 1 ? Number(pickerEl.value) || 0 : 0;
        return filenames[idx];
      };

      const presets = Array.isArray(options?.presets) ? options.presets : [];
      const history = Array.isArray(options?.history) ? options.history : [];
      if (presetsEl && (presets.length > 0 || history.length > 0)) {
        presetsEl.replaceChildren();
        const addChip = (label, pattern, isPreset) => {
          const item = this.#cloneTemplate("template.manaba-ext-preset-chip-tpl");
          const btn = item.querySelector("[data-manaba-ext-preset-chip]");
          if (!btn) return;
          btn.textContent = label;
          btn.title = pattern;
          btn.addEventListener("click", () => {
            const baseName = getCurrentOriginalName();
            const split = root.FilenameUtils?.splitExtension?.(baseName) || {
              stem: baseName,
              ext: "",
            };
            const nextValue = isPreset && root.RenamePresets?.expandTemplate
              ? root.RenamePresets.expandTemplate(pattern, {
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

      const selectInitialStem = (name) => {
        inputEl.value = name;
        const { stem } = root.FilenameUtils.splitExtension(name);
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

      return new Promise((resolve) => {
        let resolved = false;
        const cleanup = (result) => {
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
          const validation = root.NameValidator
            ? root.NameValidator.validate(
              inputEl.value,
              originalName,
              this.config.ui.validation || {},
            )
            : {
              valid: Boolean(inputEl.value.trim()),
              sanitized: root.FilenameUtils.sanitizeFilename(
                inputEl.value,
                root.FilenameUtils.splitExtension(originalName).ext,
              ).filename,
              errors: [this.config.ui.dialogEmptyError],
              changed: false,
            };

          if (!validation.valid || !validation.sanitized) {
            errorEl.textContent = validation.errors[0] || this.config.ui.dialogEmptyError;
            errorEl.dataset.state = "visible";
            inputEl.focus();
            return;
          }

          if (typeof dialog.close === "function") {
            dialog.close("confirm");
          }
          const payload = {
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
     * @param {string} title
     * @param {string} message
     * @param {string} [confirmLabel]
     * @returns {Promise<boolean>}
     */
    confirmAction(title, message, confirmLabel) {
      const dialog = this.#cloneTemplate("template.manaba-ext-confirm-dialog-tpl");
      const form = dialog.querySelector("form");
      const titleEl = dialog.querySelector('[data-manaba-ext-field="title"]');
      const messageEl = dialog.querySelector('[data-manaba-ext-field="message"]');
      const cancelBtn = dialog.querySelector('[data-manaba-ext-action="cancel"]');
      const confirmBtn = dialog.querySelector('[data-manaba-ext-action="confirm"]');

      titleEl.textContent = title;
      messageEl.textContent = message;
      cancelBtn.textContent = this.config.ui.dialogCancelLabel;
      confirmBtn.textContent = confirmLabel || this.config.ui.dialogConfirmLabel;

      this.doc.body.appendChild(dialog);

      return new Promise((resolve) => {
        let resolved = false;
        const finish = (value) => {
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

  root.UiManager = UiManager;
})();
