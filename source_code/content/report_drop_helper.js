// content/report_drop_helper.js — レポート提出フォームのファイル入力への D&D リネーム連携

(() => {
  const root = globalThis.ManabaExt ?? (globalThis.ManabaExt = {});

  const FILE_INPUT_SELECTOR = '.report-form input[type="file"], .report-formV2 input[type="file"]';

  /**
   * レポート提出フォームのファイル入力近傍にドロップゾーンを注入し、
   * ドロップされたファイルをリネームダイアログ経由で input.files へ投入するクラス
   */
  class ManabaReportDropHelper {
    /**
     * @param {object} config
     * @param {object} uiManager
     * @param {{
     *   documentRef?: Document,
     *   locationRef?: Location,
     *   storageGet?: (keys: any) => Promise<any>,
     *   storageSet?: (items: object) => Promise<void>,
     *   nowProvider?: () => Date | number
     * }} [options]
     */
    constructor(config, uiManager, options = {}) {
      this.config = config ?? {};
      this.ui = uiManager;
      this.doc = options.documentRef || globalThis.document;
      this.loc = options.locationRef || globalThis.location;
      this.storageGet = options.storageGet ||
        ((keys) => root.BrowserApi.storageGet(keys));
      this.storageSet = options.storageSet ||
        ((items) => root.BrowserApi.storageSet(items));
      this.nowProvider = options.nowProvider || (() => new Date());
      this.settings = { reportDropRenameEnabled: true };
      this.bindings = [];
      this.injected = [];
    }

    get storageKey() {
      return this.config?.storageKeys?.renamePresets || "manabaExtRenamePresets";
    }

    init(settings = {}) {
      this.settings = {
        reportDropRenameEnabled: settings.reportDropRenameEnabled ?? true,
      };
      if (!this.settings.reportDropRenameEnabled || !this.doc) return;
      const inputs = this.doc.querySelectorAll?.(FILE_INPUT_SELECTOR) ?? [];
      for (const input of inputs) {
        this.#injectZone(input);
      }
    }

    updateSettings(settings = {}) {
      this.destroy();
      this.init(settings);
    }

    destroy() {
      for (const { target, type, handler } of this.bindings) {
        target.removeEventListener?.(type, handler);
      }
      this.bindings = [];
      for (const el of this.injected) {
        el.remove?.();
      }
      this.injected = [];
    }

    #cloneTemplate(selector) {
      for (const scope of [this.ui?.templatesRoot, this.doc]) {
        const first = scope?.querySelector?.(selector)?.content?.firstElementChild;
        if (first) {
          return first.cloneNode(true);
        }
      }
      return null;
    }

    #injectZone(input) {
      const zone = this.#cloneTemplate("template.manaba-ext-drop-zone-tpl");
      if (!zone) return;
      if (!zone.dataset.dropState) {
        zone.dataset.dropState = "idle";
      }
      const form = input.closest?.("form") ??
        input.closest?.(".report-form, .report-formV2");
      const dropzone = form?.querySelector?.(".dropzone");
      if (dropzone?.insertAdjacentElement) {
        dropzone.insertAdjacentElement("afterend", zone);
      } else if (dropzone?.parentElement?.insertBefore) {
        dropzone.parentElement.insertBefore(zone, dropzone.nextSibling || null);
      } else {
        input.insertAdjacentElement?.("beforebegin", zone);
      }
      this.injected.push(zone);
      this.#bindZoneEvents(zone, input);
    }

    #bindZoneEvents(zone, input) {
      const onDragOver = (event) => {
        event.preventDefault?.();
        event.stopPropagation?.();
        zone.dataset.dropState = "active";
      };
      const onDragLeave = (event) => {
        event.preventDefault?.();
        zone.dataset.dropState = "idle";
      };
      const onDrop = (event) => {
        event.preventDefault?.();
        event.stopPropagation?.();
        zone.dataset.dropState = "idle";
        const file = event.dataTransfer?.files?.[0];
        if (file) {
          this.#handleDroppedFile(input, file).catch(() => {
            // リネーム失敗時は manaba 標準の提出操作に委ねる
          });
        }
      };
      for (
        const [type, handler] of [
          ["dragenter", onDragOver],
          ["dragover", onDragOver],
          ["dragleave", onDragLeave],
          ["drop", onDrop],
        ]
      ) {
        zone.addEventListener?.(type, handler);
        this.bindings.push({ target: zone, type, handler });
      }
    }

    async #handleDroppedFile(input, file) {
      if (typeof this.ui?.promptRename !== "function") return;
      const problemText = this.doc.querySelector?.("table.stdlist-report")?.textContent ?? "";
      const expectedExtensions = root.RenamePresets?.extractExpectedExtensions?.(problemText) ??
        [];
      const store = await this.#readStore();
      const presets = [
        ...(root.RenamePresets?.getDefaultPresets?.() ?? []),
        ...store.presets.map((pattern) => ({ label: pattern, pattern })),
      ];
      const result = await this.ui.promptRename([file.name], {
        expectedExtensions,
        context: this.#buildContext(file),
        presets,
        history: store.history,
      });
      if (!result?.newFilename) return;
      const assigned = this.#assignFile(input, file, result.newFilename);
      if (!assigned) return;
      const nextHistory = root.RenamePresets?.recordHistory?.(
        store.history,
        result.pattern ?? result.newFilename,
      ) ?? store.history;
      await this.storageSet({
        [this.storageKey]: { ...store, history: nextHistory },
      });
    }

    #buildContext(file) {
      const course = this.doc.querySelector?.(".pageheader-course-coursename a")
        ?.textContent?.trim() ?? "";
      const split = root.FilenameUtils?.splitExtension?.(file.name) ?? {
        stem: file.name,
        ext: "",
      };
      return {
        course,
        title: this.#extractReportTitle(),
        stem: split.stem,
        ext: split.ext,
      };
    }

    #extractReportTitle() {
      const table = this.doc.querySelector?.("table.stdlist-report");
      const rows = table?.querySelectorAll?.("tr") ?? [];
      for (const row of rows) {
        const header = row.querySelector?.("th")?.textContent ?? "";
        if (/課題|タイトル|title/i.test(header)) {
          const value = (row.querySelector?.("td")?.textContent ?? "").trim();
          if (value) return value;
        }
      }
      return "";
    }

    #assignFile(input, file, newFilename) {
      const FileCtor = globalThis.File;
      const DataTransferCtor = globalThis.DataTransfer;
      if (typeof FileCtor !== "function" || typeof DataTransferCtor !== "function") {
        return false;
      }
      const renamed = new FileCtor([file], newFilename, {
        type: file.type,
        lastModified: file.lastModified,
      });
      const transfer = new DataTransferCtor();
      transfer.items.add(renamed);
      input.files = transfer.files;
      input.dispatchEvent?.(new globalThis.Event("change", { bubbles: true }));
      return true;
    }

    async #readStore() {
      try {
        const raw = await this.storageGet(this.storageKey);
        const value = raw?.[this.storageKey];
        return {
          history: Array.isArray(value?.history) ? [...value.history] : [],
          presets: Array.isArray(value?.presets) ? [...value.presets] : [],
        };
      } catch {
        return { history: [], presets: [] };
      }
    }
  }

  root.ManabaReportDropHelper = ManabaReportDropHelper;
})();
