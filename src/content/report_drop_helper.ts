// content/report_drop_helper.ts — レポート提出フォームのファイル入力への D&D リネーム連携

import { BrowserApi } from "../shared/browser_api.ts";
import { FilenameUtils } from "../shared/filename_utils.ts";
import { type RenamePreset, RenamePresets } from "../shared/rename_presets.ts";
import type { ExtensionConfig, UserSettings } from "../types/config.ts";

const FILE_INPUT_SELECTOR = '.report-form input[type="file"], .report-formV2 input[type="file"]';

export type StorageGetFn = (
  keys?: string | string[] | Record<string, unknown> | null,
) => Promise<Record<string, unknown>>;

export type StorageSetFn = (items: Record<string, unknown>) => Promise<void>;

export interface RenamePromptContext {
  course: string;
  title: string;
  stem: string;
  ext: string;
}

export interface RenamePromptOptions {
  expectedExtensions: string[];
  context: RenamePromptContext;
  presets: RenamePreset[];
  history: string[];
}

export interface RenamePromptResult {
  newFilename?: string;
  pattern?: string;
}

interface UiManagerLike {
  templatesRoot?: {
    querySelector?: (selector: string) => Element | null;
  } | null;
  promptRename?: (
    filenames: string[],
    options: RenamePromptOptions,
  ) => Promise<RenamePromptResult | null | undefined>;
}

interface EventBinding {
  target: EventTarget;
  type: string;
  handler: EventListener;
}

interface RenamePresetStore {
  history: string[];
  presets: string[];
}

export interface ReportDropHelperOptions {
  documentRef?: Document;
  locationRef?: { pathname?: string } | Location;
  storageGet?: StorageGetFn;
  storageSet?: StorageSetFn;
  nowProvider?: () => Date | number;
}

/**
 * レポート提出フォームのファイル入力近傍にドロップゾーンを注入し、
 * ドロップされたファイルをリネームダイアログ経由で input.files へ投入するクラス
 */
export class ManabaReportDropHelper {
  config: Partial<ExtensionConfig>;
  ui: UiManagerLike | null;
  doc: Document | undefined;
  loc: { pathname?: string } | Location | undefined;
  storageGet: StorageGetFn;
  storageSet: StorageSetFn;
  nowProvider: () => Date | number;
  settings: { reportDropRenameEnabled: boolean };
  bindings: EventBinding[];
  injected: HTMLElement[];

  constructor(
    config: Partial<ExtensionConfig> | null | undefined,
    uiManager: UiManagerLike | null | undefined,
    options: ReportDropHelperOptions = {},
  ) {
    this.config = config ?? {};
    this.ui = uiManager ?? null;
    this.doc = options.documentRef || globalThis.document;
    this.loc = options.locationRef || globalThis.location;
    this.storageGet = options.storageGet || ((keys) => BrowserApi.storageGet(keys));
    this.storageSet = options.storageSet || ((items) => BrowserApi.storageSet(items));
    this.nowProvider = options.nowProvider || (() => new Date());
    this.settings = { reportDropRenameEnabled: true };
    this.bindings = [];
    this.injected = [];
  }

  get storageKey(): string {
    return this.config?.storageKeys?.renamePresets || "manabaExtRenamePresets";
  }

  init(settings: Partial<UserSettings> = {}): void {
    this.settings = {
      reportDropRenameEnabled: settings.reportDropRenameEnabled ?? true,
    };
    if (!this.settings.reportDropRenameEnabled || !this.doc) return;
    const inputs = this.doc.querySelectorAll?.(FILE_INPUT_SELECTOR) ?? [];
    for (let i = 0; i < inputs.length; i++) {
      const input = inputs[i] as HTMLInputElement;
      this.#injectZone(input);
    }
  }

  updateSettings(settings: Partial<UserSettings> = {}): void {
    this.destroy();
    this.init(settings);
  }

  destroy(): void {
    for (const { target, type, handler } of this.bindings) {
      target.removeEventListener?.(type, handler);
    }
    this.bindings = [];
    for (const el of this.injected) {
      el.remove?.();
    }
    this.injected = [];
  }

  #cloneTemplate(selector: string): HTMLElement | null {
    for (const scope of [this.ui?.templatesRoot, this.doc]) {
      const template = scope?.querySelector?.(selector) as HTMLTemplateElement | null | undefined;
      const first = template?.content?.firstElementChild;
      if (first) {
        return first.cloneNode(true) as HTMLElement;
      }
    }
    return null;
  }

  #injectZone(input: HTMLInputElement): void {
    const zone = this.#cloneTemplate("template.manaba-ext-drop-zone-tpl");
    if (!zone) return;
    if (!zone.dataset.dropState) {
      zone.dataset.dropState = "idle";
    }
    const form = input.closest?.("form") ?? input.closest?.(".report-form, .report-formV2");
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

  #bindZoneEvents(zone: HTMLElement, input: HTMLInputElement): void {
    const onDragOver: EventListener = (event) => {
      event.preventDefault?.();
      event.stopPropagation?.();
      zone.dataset.dropState = "active";
    };
    const onDragLeave: EventListener = (event) => {
      event.preventDefault?.();
      zone.dataset.dropState = "idle";
    };
    const onDrop: EventListener = (event) => {
      event.preventDefault?.();
      event.stopPropagation?.();
      zone.dataset.dropState = "idle";
      const file = (event as DragEvent).dataTransfer?.files?.[0];
      if (file) {
        this.#handleDroppedFile(input, file).catch(() => {
          // リネーム失敗時は manaba 標準の提出操作に委ねる
        });
      }
    };
    const pairs: Array<[string, EventListener]> = [
      ["dragenter", onDragOver],
      ["dragover", onDragOver],
      ["dragleave", onDragLeave],
      ["drop", onDrop],
    ];
    for (const [type, handler] of pairs) {
      zone.addEventListener?.(type, handler);
      this.bindings.push({ target: zone, type, handler });
    }
  }

  async #handleDroppedFile(input: HTMLInputElement, file: File): Promise<void> {
    if (typeof this.ui?.promptRename !== "function") return;
    const problemText = this.doc?.querySelector?.("table.stdlist-report")?.textContent ?? "";
    const expectedExtensions = RenamePresets.extractExpectedExtensions(problemText);
    const store = await this.#readStore();
    const presets: RenamePreset[] = [
      ...RenamePresets.getDefaultPresets(),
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
    const nextHistory = RenamePresets.recordHistory(
      store.history,
      result.pattern ?? result.newFilename,
    );
    await this.storageSet({
      [this.storageKey]: { ...store, history: nextHistory },
    });
  }

  #buildContext(file: File): RenamePromptContext {
    const course =
      this.doc?.querySelector?.(".pageheader-course-coursename a")?.textContent?.trim() ?? "";
    const split = FilenameUtils.splitExtension(file.name);
    return {
      course,
      title: this.#extractReportTitle(),
      stem: split.stem,
      ext: split.ext,
    };
  }

  #extractReportTitle(): string {
    const table = this.doc?.querySelector?.("table.stdlist-report");
    const rows = table?.querySelectorAll?.("tr") ?? [];
    for (let i = 0; i < rows.length; i++) {
      const row = rows[i];
      const header = row.querySelector?.("th")?.textContent ?? "";
      if (/課題|タイトル|title/i.test(header)) {
        const value = (row.querySelector?.("td")?.textContent ?? "").trim();
        if (value) return value;
      }
    }
    return "";
  }

  #assignFile(input: HTMLInputElement, file: File, newFilename: string): boolean {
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

  async #readStore(): Promise<RenamePresetStore> {
    try {
      const raw = await this.storageGet(this.storageKey);
      const value = raw?.[this.storageKey] as { history?: unknown; presets?: unknown } | undefined;
      return {
        history: Array.isArray(value?.history) ? [...(value.history as string[])] : [],
        presets: Array.isArray(value?.presets) ? [...(value.presets as string[])] : [],
      };
    } catch {
      return { history: [], presets: [] };
    }
  }
}
