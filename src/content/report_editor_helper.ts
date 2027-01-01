// content/report_editor_helper.ts — レポート・アンケート等の textarea に対する自動下書き保存と文字数カウント

import { BrowserApi } from "../shared/browser_api.ts";
import { TextMetrics } from "../shared/text_metrics.ts";
import type { ExtensionConfig, UserSettings } from "../types/config.ts";

const TEXTAREA_SELECTOR = 'textarea[name="RptSubmitText"], form textarea';
const COMMIT_BUTTON_SELECTOR =
  'input[type="submit"][name*="commitdone" i], input[type="submit"][value="提出"], ' +
  'button[name*="commitdone" i], button[value="提出"]';
const DRAFT_TTL_MS = 30 * 24 * 60 * 60 * 1000;
const DRAFT_MAX_ITEMS = 50;
const PREVIEW_LENGTH = 40;
const METRIC_KEYS = [
  "charsWithSpaces",
  "charsWithoutSpaces",
  "words",
  "sentences",
  "lines",
] as const;

export type StorageGetFn = (
  keys?: string | string[] | Record<string, unknown> | null,
) => Promise<Record<string, unknown>>;

export type StorageSetFn = (items: Record<string, unknown>) => Promise<void>;

interface UiManagerLike {
  templatesRoot?: {
    querySelector?: (selector: string) => Element | null;
  } | null;
}

interface EventBinding {
  target: EventTarget;
  type: string;
  handler: EventListener;
}

interface PendingDraft {
  key: string;
  text: string;
  fieldName: string;
}

interface DraftEntry {
  text: string;
  updatedAt: string;
  pathname: string;
  fieldName: string;
}

type DraftStore = Record<string, DraftEntry>;

export interface ReportEditorHelperOptions {
  documentRef?: Document;
  locationRef?: { pathname?: string } | Location;
  storageGet?: StorageGetFn;
  storageSet?: StorageSetFn;
  uiManager?: UiManagerLike | null;
  nowProvider?: () => Date | number;
  debounceMs?: number;
}

/**
 * textarea の自動下書き保存（storage.local）と文字数メトリクスバーの表示を担うクラス。
 * サーバー読込済みの既存値を無断で上書きせず、保存済み下書きは復元バー経由でのみ反映する
 */
export class ManabaReportEditorHelper {
  config: Partial<ExtensionConfig>;
  doc: Document | undefined;
  loc: { pathname?: string } | Location | undefined;
  ui: UiManagerLike | null;
  storageGet: StorageGetFn;
  storageSet: StorageSetFn;
  nowProvider: () => Date | number;
  debounceMs: number;
  settings: { reportDraftAutoSaveEnabled: boolean; reportCharCountEnabled: boolean };
  textareas: HTMLTextAreaElement[];
  pending: Map<string, PendingDraft>;
  timers: Map<string, ReturnType<typeof globalThis.setTimeout>>;
  metricBars: Map<HTMLTextAreaElement, HTMLElement>;
  bindings: EventBinding[];
  injected: HTMLElement[];

  constructor(
    config: Partial<ExtensionConfig> | null | undefined,
    options: ReportEditorHelperOptions = {},
  ) {
    this.config = config ?? {};
    this.doc = options.documentRef || globalThis.document;
    this.loc = options.locationRef || globalThis.location;
    this.ui = options.uiManager || null;
    this.storageGet = options.storageGet || ((keys) => BrowserApi.storageGet(keys));
    this.storageSet = options.storageSet || ((items) => BrowserApi.storageSet(items));
    this.nowProvider = options.nowProvider || (() => new Date());
    this.debounceMs = options.debounceMs ?? 500;
    this.settings = { reportDraftAutoSaveEnabled: true, reportCharCountEnabled: true };
    this.textareas = [];
    this.pending = new Map();
    this.timers = new Map();
    this.metricBars = new Map();
    this.bindings = [];
    this.injected = [];
  }

  get storageKey(): string {
    return this.config?.storageKeys?.reportDrafts || "manabaExtReportDrafts";
  }

  get pathname(): string {
    return this.loc?.pathname || "";
  }

  async init(settings: Partial<UserSettings> = {}): Promise<void> {
    this.#applySettings(settings);
    if (!this.doc) return;
    this.textareas = this.#collectTextareas();
    if (this.settings.reportCharCountEnabled) {
      this.#injectMetricsBars();
    }
    if (this.settings.reportDraftAutoSaveEnabled) {
      this.#bindDraftInputs();
      this.#bindCommitHandlers();
      this.#bindLifecycle();
      await this.#showDraftBanners();
    }
  }

  async updateSettings(settings: Partial<UserSettings> = {}): Promise<void> {
    this.destroy();
    await this.init(settings);
  }

  destroy(): void {
    for (const timer of this.timers.values()) {
      globalThis.clearTimeout(timer);
    }
    this.timers.clear();
    this.pending.clear();
    for (const { target, type, handler } of this.bindings) {
      target.removeEventListener?.(type, handler);
    }
    this.bindings = [];
    for (const el of this.injected) {
      el.remove?.();
    }
    this.injected = [];
    this.metricBars.clear();
    this.textareas = [];
  }

  #applySettings(settings: Partial<UserSettings>): void {
    this.settings = {
      reportDraftAutoSaveEnabled: settings.reportDraftAutoSaveEnabled ?? true,
      reportCharCountEnabled: settings.reportCharCountEnabled ?? true,
    };
  }

  #collectTextareas(): HTMLTextAreaElement[] {
    const found = this.doc?.querySelectorAll?.(TEXTAREA_SELECTOR) ?? [];
    const list: HTMLTextAreaElement[] = [];
    for (let i = 0; i < found.length; i++) {
      const textarea = found[i] as HTMLTextAreaElement;
      if (textarea.readOnly || textarea.disabled) continue;
      if (textarea.getAttribute?.("data-manaba-ext-ignore") === "true") continue;
      if (textarea.dataset?.manabaExtIgnore === "true") continue;
      list.push(textarea);
    }
    return list;
  }

  #draftKey(textarea: HTMLTextAreaElement, idx: number): string {
    return `draft:${this.pathname}:${textarea.name || idx}`;
  }

  #nowMs(): number {
    const now = this.nowProvider();
    if (now instanceof Date) return now.getTime();
    const ms = Number(now);
    return Number.isFinite(ms) ? ms : Date.now();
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

  // --- 文字数メトリクスバー ---

  #injectMetricsBars(): void {
    for (const textarea of this.textareas) {
      const bar = this.#cloneTemplate("template.manaba-ext-metrics-bar-tpl");
      if (!bar) continue;
      textarea.insertAdjacentElement?.("afterend", bar);
      this.injected.push(bar);
      this.metricBars.set(textarea, bar);
      const handler: EventListener = () => this.#updateMetrics(bar, textarea.value);
      textarea.addEventListener?.("input", handler);
      this.bindings.push({ target: textarea, type: "input", handler });
      handler(new Event("input"));
    }
  }

  #updateMetrics(bar: HTMLElement, text: string): void {
    const metrics = TextMetrics.analyze(text ?? "");
    for (const key of METRIC_KEYS) {
      const el = bar.querySelector?.(`[data-manaba-ext-field="${key}"]`);
      if (el) {
        el.textContent = String(metrics[key]);
      }
    }
  }

  #refreshMetricsFor(textarea: HTMLTextAreaElement): void {
    const bar = this.metricBars.get(textarea);
    if (bar) {
      this.#updateMetrics(bar, textarea.value);
    }
  }

  // --- 自動下書き保存 ---

  #bindDraftInputs(): void {
    for (const [idx, textarea] of this.textareas.entries()) {
      const handler: EventListener = () => this.#scheduleSave(textarea, idx);
      textarea.addEventListener?.("input", handler);
      this.bindings.push({ target: textarea, type: "input", handler });
    }
  }

  #scheduleSave(textarea: HTMLTextAreaElement, idx: number): void {
    const key = this.#draftKey(textarea, idx);
    this.pending.set(key, {
      key,
      text: textarea.value ?? "",
      fieldName: textarea.name || String(idx),
    });
    const existing = this.timers.get(key);
    if (existing !== undefined) {
      globalThis.clearTimeout(existing);
    }
    this.timers.set(
      key,
      globalThis.setTimeout(() => {
        this.timers.delete(key);
        this.#flushKey(key).catch(() => {
          // 保存失敗時も次の入力で再試行されるためここでは握りつぶす
        });
      }, this.debounceMs),
    );
  }

  async #flushKey(key: string): Promise<void> {
    const entry = this.pending.get(key);
    if (!entry) return;
    this.pending.delete(key);
    await this.#saveDraft(entry);
  }

  async #flushPending(): Promise<void> {
    const keys = [...this.pending.keys()];
    for (const key of keys) {
      const timer = this.timers.get(key);
      if (timer !== undefined) {
        globalThis.clearTimeout(timer);
        this.timers.delete(key);
      }
    }
    await Promise.all(
      keys.map((key) =>
        this.#flushKey(key).catch(() => {
          // beforeunload 等でのベストエフォート保存のためエラーは握りつぶす
        }),
      ),
    );
  }

  async #saveDraft(entry: PendingDraft): Promise<void> {
    const store = await this.#readStore();
    const nowMs = this.#nowMs();
    store[entry.key] = {
      text: entry.text,
      updatedAt: new Date(nowMs).toISOString(),
      pathname: this.pathname,
      fieldName: entry.fieldName,
    };
    ManabaReportEditorHelper.#pruneStore(store, nowMs);
    await this.storageSet({ [this.storageKey]: store });
  }

  static #pruneStore(store: DraftStore, nowMs: number): void {
    for (const [key, value] of Object.entries(store)) {
      const updated = Date.parse(value?.updatedAt ?? "");
      if (!Number.isFinite(updated) || nowMs - updated > DRAFT_TTL_MS) {
        delete store[key];
      }
    }
    const sorted = Object.entries(store).sort(
      (a, b) => Date.parse(a[1]?.updatedAt ?? "") - Date.parse(b[1]?.updatedAt ?? ""),
    );
    while (sorted.length > DRAFT_MAX_ITEMS) {
      const oldest = sorted.shift();
      if (oldest) delete store[oldest[0]];
    }
  }

  async #readStore(): Promise<DraftStore> {
    try {
      const raw = await this.storageGet(this.storageKey);
      const value = raw?.[this.storageKey];
      return value && typeof value === "object" ? { ...(value as DraftStore) } : {};
    } catch {
      return {};
    }
  }

  // --- 復元バー ---

  async #showDraftBanners(): Promise<void> {
    const store = await this.#readStore();
    for (const [idx, textarea] of this.textareas.entries()) {
      const key = this.#draftKey(textarea, idx);
      const draft = store[key];
      if (!draft || typeof draft.text !== "string" || draft.text === "") continue;
      if (draft.text === (textarea.value ?? "")) continue;
      this.#insertBanner(textarea, key, draft);
    }
  }

  #insertBanner(textarea: HTMLTextAreaElement, key: string, draft: DraftEntry): void {
    const banner = this.#cloneTemplate("template.manaba-ext-draft-banner-tpl");
    if (!banner) return;
    const updated = banner.querySelector?.('[data-manaba-ext-field="draft-updated"]');
    if (updated) {
      updated.textContent = ManabaReportEditorHelper.#formatDateTime(draft.updatedAt);
    }
    const preview = banner.querySelector?.('[data-manaba-ext-field="draft-preview"]');
    if (preview) {
      const flattened = draft.text.replace(/\s+/g, " ").trim();
      preview.textContent =
        flattened.length > PREVIEW_LENGTH ? `${flattened.slice(0, PREVIEW_LENGTH)}…` : flattened;
    }
    const restoreBtn = banner.querySelector?.('[data-manaba-ext-action="restore-draft"]');
    if (restoreBtn) {
      const handler: EventListener = () => {
        textarea.value = draft.text;
        this.#removeBanner(banner);
        this.#refreshMetricsFor(textarea);
      };
      restoreBtn.addEventListener?.("click", handler);
      this.bindings.push({ target: restoreBtn, type: "click", handler });
    }
    const discardBtn = banner.querySelector?.('[data-manaba-ext-action="discard-draft"]');
    if (discardBtn) {
      const handler: EventListener = () => {
        this.#discardDraft(key)
          .catch(() => {
            // 削除失敗時もバーは閉じる
          })
          .finally(() => this.#removeBanner(banner));
      };
      discardBtn.addEventListener?.("click", handler);
      this.bindings.push({ target: discardBtn, type: "click", handler });
    }
    textarea.insertAdjacentElement?.("beforebegin", banner);
    this.injected.push(banner);
  }

  #removeBanner(banner: HTMLElement): void {
    banner.remove?.();
    const idx = this.injected.indexOf(banner);
    if (idx >= 0) {
      this.injected.splice(idx, 1);
    }
  }

  async #discardDraft(key: string): Promise<void> {
    const store = await this.#readStore();
    if (key in store) {
      delete store[key];
      await this.storageSet({ [this.storageKey]: store });
    }
  }

  static #formatDateTime(iso: string): string {
    const date = new Date(iso);
    if (Number.isNaN(date.getTime())) return "";
    const pad = (n: number) => String(n).padStart(2, "0");
    return (
      `${date.getFullYear()}/${pad(date.getMonth() + 1)}/${pad(date.getDate())} ` +
      `${pad(date.getHours())}:${pad(date.getMinutes())}`
    );
  }

  // --- 提出確定時の下書き削除 ---

  #bindCommitHandlers(): void {
    const forms = new Set<HTMLFormElement>();
    for (const textarea of this.textareas) {
      const form = textarea.closest?.("form");
      if (form) {
        forms.add(form);
      }
    }
    for (const form of forms) {
      const buttons = form.querySelectorAll?.(COMMIT_BUTTON_SELECTOR) ?? [];
      for (let i = 0; i < buttons.length; i++) {
        const button = buttons[i];
        const handler: EventListener = () => {
          this.#deleteDraftsForForm(form).catch(() => {
            // 削除失敗時は次回の保存・削除で再試行される
          });
        };
        button.addEventListener?.("click", handler);
        this.bindings.push({ target: button, type: "click", handler });
      }
      const submitHandler: EventListener = (event) => {
        if (ManabaReportEditorHelper.#isCommitButton((event as SubmitEvent)?.submitter)) {
          this.#deleteDraftsForForm(form).catch(() => {
            // 削除失敗時は次回の保存・削除で再試行される
          });
        }
      };
      form.addEventListener?.("submit", submitHandler);
      this.bindings.push({ target: form, type: "submit", handler: submitHandler });
    }
  }

  static #isCommitButton(el: EventTarget | Element | null | undefined): boolean {
    if (!el || typeof el !== "object") return false;
    const candidate = el as {
      getAttribute?: (name: string) => string | null;
      name?: string;
      value?: string;
    };
    const name = String(candidate.getAttribute?.("name") ?? candidate.name ?? "").toLowerCase();
    const value = String(candidate.getAttribute?.("value") ?? candidate.value ?? "");
    return name.includes("commitdone") || value === "提出";
  }

  async #deleteDraftsForForm(form: HTMLFormElement): Promise<void> {
    const keys: string[] = [];
    for (const [idx, textarea] of this.textareas.entries()) {
      if (textarea.closest?.("form") === form) {
        keys.push(this.#draftKey(textarea, idx));
      }
    }
    if (keys.length === 0) return;
    for (const key of keys) {
      this.pending.delete(key);
      const timer = this.timers.get(key);
      if (timer !== undefined) {
        globalThis.clearTimeout(timer);
        this.timers.delete(key);
      }
    }
    const store = await this.#readStore();
    let changed = false;
    for (const key of keys) {
      if (key in store) {
        delete store[key];
        changed = true;
      }
    }
    if (changed) {
      await this.storageSet({ [this.storageKey]: store });
    }
  }

  // --- ページ離脱時のフラッシュ ---

  #bindLifecycle(): void {
    const win: EventTarget = this.doc?.defaultView ?? globalThis;
    const beforeUnloadHandler: EventListener = () => {
      this.#flushPending().catch(() => {
        // 離脱時のベストエフォート保存のためエラーは握りつぶす
      });
    };
    win.addEventListener?.("beforeunload", beforeUnloadHandler);
    this.bindings.push({ target: win, type: "beforeunload", handler: beforeUnloadHandler });

    const visibilityHandler: EventListener = () => {
      if ((this.doc?.visibilityState ?? "visible") === "hidden") {
        this.#flushPending().catch(() => {
          // 非表示遷移時のベストエフォート保存のためエラーは握りつぶす
        });
      }
    };
    this.doc?.addEventListener?.("visibilitychange", visibilityHandler);
    if (this.doc) {
      this.bindings.push({
        target: this.doc,
        type: "visibilitychange",
        handler: visibilityHandler,
      });
    }
  }
}
