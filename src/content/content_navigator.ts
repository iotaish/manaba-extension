// content/content_navigator.ts — manaba コンテンツの前後ナビ（前後リンク・全ページジャンプ）

import { BrowserApi } from "../shared/browser_api.ts";

const CACHE_PREFIX = "manabaExtContentList:";
const memoryCache = new Map<string, ContentListEntry[]>();

type FetchLike = (input: string | URL | Request, init?: RequestInit) => Promise<Response>;

interface UiManagerLike {
  templatesRoot?: {
    querySelector?: (selector: string) => Element | null;
  } | null;
}

export interface ContentNavigatorConfig {
  contentNav?: Record<string, string | undefined>;
  ui?: Record<string, unknown>;
}

export interface ContentNavigatorLocationLike {
  href: string;
  assign?: (url: string) => void;
}

export interface ContentNavigatorOptions {
  documentRef?: Document;
  locationRef?: ContentNavigatorLocationLike;
  fetchImpl?: FetchLike;
  uiManager?: UiManagerLike | null;
  sendMessage?: (message: Record<string, unknown>) => Promise<unknown>;
}

export interface ContentListEntry {
  href: string;
  title: string;
}

export interface ContentLocationInfo {
  kind: "page" | "course" | "other";
  pageId?: string;
  courseId?: string;
  href: string;
}

export interface ContentNeighbors {
  index: number;
  current: ContentListEntry | null;
  prev: ContentListEntry | null;
  next: ContentListEntry | null;
}

/**
 * /ct/page_* ページに前後コンテンツへのナビゲーションを注入するクラス
 */
export class ManabaContentNavigator {
  config: ContentNavigatorConfig;
  ui: UiManagerLike | null;
  doc: Document | undefined;
  loc: ContentNavigatorLocationLike | undefined;
  fetchImpl: FetchLike | undefined;
  sendMessage: (message: Record<string, unknown>) => Promise<unknown>;
  enabled: boolean;
  injectedNavs: HTMLElement[];
  refreshPromise: Promise<void> | null;

  constructor(config: ContentNavigatorConfig, options: ContentNavigatorOptions = {}) {
    this.config = config;
    this.ui = options.uiManager || null;
    this.doc = options.documentRef || globalThis.document;
    this.loc = options.locationRef || globalThis.location;
    this.fetchImpl = options.fetchImpl || globalThis.fetch?.bind(globalThis);
    this.sendMessage = options.sendMessage ?? ((msg) => BrowserApi.sendMessage(msg));
    this.enabled = true;
    this.injectedNavs = [];
    this.refreshPromise = null;
  }

  /**
   * 設定を適用してナビを注入する
   */
  async init(settings: { contentNavEnabled?: boolean } = {}): Promise<void> {
    this.enabled = Boolean(settings.contentNavEnabled ?? true);
    if (!this.enabled) return;
    await this.#refresh();
  }

  /**
   * 設定を更新する（OFF で注入済みナビを削除）
   */
  updateSettings(settings: { contentNavEnabled?: boolean } = {}): void {
    const wasEnabled = this.enabled;
    this.enabled = Boolean(settings.contentNavEnabled ?? true);
    if (!this.enabled) {
      this.#removeNavs();
      return;
    }
    if (!wasEnabled) {
      void this.#refresh();
    }
  }

  destroy(): void {
    this.#removeNavs();
  }

  /**
   * Location からページ種別と ID を解析する
   */
  static parseLocation(
    locationRef: { href?: string } | Location | null | undefined,
  ): ContentLocationInfo {
    const href = String(locationRef?.href ?? "");
    let pathname = href;
    try {
      pathname = new URL(href).pathname;
    } catch {
      // URL として解釈できない場合はそのままパスとして扱う
    }
    const pageMatch = pathname.match(/\/ct\/page_(\d+)c(\d+)/);
    if (pageMatch) {
      return { kind: "page", pageId: pageMatch[1], courseId: pageMatch[2], href };
    }
    const courseMatch = pathname.match(/\/ct\/course_(\d+)_page/);
    if (courseMatch) {
      return { kind: "course", courseId: courseMatch[1], href };
    }
    return { kind: "other", href };
  }

  /**
   * コースコンテンツ一覧 HTML から順序付きページ一覧を抽出する
   */
  static extractContentList(html: string | null | undefined): ContentListEntry[] {
    const source = String(html ?? "");
    if (!source) return [];
    if (typeof globalThis.DOMParser === "function") {
      try {
        const parsed = new DOMParser().parseFromString(source, "text/html");
        const anchors = parsed.querySelectorAll(
          "table.contentslist td.about-contents a[href^='page_']",
        );
        return ManabaContentNavigator.#entriesFromAnchors(anchors);
      } catch {
        // パース失敗時は文字列解析フォールバックへ進む
      }
    }
    return ManabaContentNavigator.#extractContentListByRegex(source);
  }

  /**
   * 一覧と現在ページから前後エントリを計算する
   */
  static computeNeighbors(entries: ContentListEntry[], currentHref: string): ContentNeighbors {
    const list = Array.isArray(entries) ? entries : [];
    let currentPath = String(currentHref ?? "");
    try {
      currentPath = new URL(currentHref).pathname;
    } catch {
      // そのまま比較に使用する
    }
    const index = list.findIndex((entry) => {
      let entryPath = String(entry?.href ?? "");
      try {
        entryPath = new URL(entry.href, currentHref).pathname;
      } catch {
        // そのまま比較に使用する
      }
      return currentPath === entryPath || currentPath.startsWith(`${entryPath}_`);
    });
    if (index === -1) {
      return { index: -1, current: null, prev: null, next: null };
    }
    return {
      index,
      current: list[index],
      prev: index > 0 ? list[index - 1] : null,
      next: index < list.length - 1 ? list[index + 1] : null,
    };
  }

  /**
   * ナビを再注入する（同時再入は既存の Promise を共有する）
   */
  #refresh(): Promise<void> {
    if (this.refreshPromise) return this.refreshPromise;
    const promise = this.#refreshInternal();
    this.refreshPromise = promise;
    const clear = () => {
      if (this.refreshPromise === promise) this.refreshPromise = null;
    };
    promise.then(clear, clear);
    return promise;
  }

  /**
   * 一覧を取得してナビを注入する（ベストエフォート・失敗時は何もしない）
   */
  async #refreshInternal(): Promise<void> {
    try {
      const info = ManabaContentNavigator.parseLocation(this.loc);
      if (info.kind !== "page" || !info.courseId) return;
      const entries = await this.#loadContentList(info.courseId);
      if (!this.enabled) return;
      const neighbors = ManabaContentNavigator.computeNeighbors(entries, info.href);
      this.#injectNavs(entries, neighbors);
    } catch {
      // ナビは補助機能のため、取得・注入の失敗は握りつぶす
    }
  }

  /**
   * コース一覧ページを取得する（sessionStorage / メモリにキャッシュ、失敗時は背景フォールバック）
   */
  async #loadContentList(courseId: string): Promise<ContentListEntry[]> {
    const cacheKey = `${CACHE_PREFIX}${courseId}`;
    const cached = ManabaContentNavigator.#readCache(cacheKey);
    if (cached) return cached;

    const courseUrl = ManabaContentNavigator.#coursePageUrl(this.loc, courseId);
    let html = "";
    try {
      if (typeof this.fetchImpl !== "function") throw new Error("fetch_unavailable");
      const response = await this.fetchImpl(courseUrl, { credentials: "include" });
      if (!response?.ok) throw new Error(`HTTP ${response?.status}`);
      html = await response.text();
    } catch {
      html = await this.#fetchViaBackground(courseUrl);
    }
    const entries = ManabaContentNavigator.extractContentList(html);
    ManabaContentNavigator.#writeCache(cacheKey, entries);
    return entries;
  }

  /**
   * 背景スクリプト経由で HTML を取得するフォールバック
   */
  async #fetchViaBackground(url: string): Promise<string> {
    if (typeof this.sendMessage !== "function") return "";
    try {
      const result = await this.sendMessage({ type: "FETCH_MANABA_HTML", url });
      if (typeof result === "string") return result;
      if (
        result &&
        typeof result === "object" &&
        "html" in result &&
        typeof (result as { html?: unknown }).html === "string"
      ) {
        return (result as { html: string }).html;
      }
    } catch {
      // フォールバックも失敗した場合は空文字を返す
    }
    return "";
  }

  /**
   * .contentsheader 直後と .articlebody 直後にナビを注入する
   */
  #injectNavs(entries: ContentListEntry[], neighbors: ContentNeighbors): void {
    if (typeof this.doc?.querySelector !== "function") return;
    this.#removeNavs();
    const targets = [
      this.doc.querySelector(".contentsheader"),
      this.doc.querySelector(".articlebody"),
    ].filter((el): el is Element => Boolean(el));
    for (const target of targets) {
      const nav = this.#buildNav(entries, neighbors);
      if (!nav) continue;
      if (typeof target.insertAdjacentElement === "function") {
        target.insertAdjacentElement("afterend", nav);
      } else if (typeof target.appendChild === "function") {
        target.appendChild(nav);
      } else {
        continue;
      }
      this.injectedNavs.push(nav);
    }
  }

  /**
   * ナビ要素を組み立てる（テンプレート優先、未読み込み時は最小限のフォールバック）
   */
  #buildNav(entries: ContentListEntry[], neighbors: ContentNeighbors): HTMLElement | null {
    if (typeof this.doc?.createElement !== "function") return null;
    const cloned = this.#cloneTemplate("template.manaba-ext-content-nav-tpl");
    let nav: HTMLElement | null;
    let prevLink: HTMLElement | null;
    let select: HTMLSelectElement | null;
    let nextLink: HTMLElement | null;
    if (cloned) {
      nav = cloned as HTMLElement;
      prevLink = nav.querySelector?.('[data-manaba-ext-field="prev"]') as HTMLElement | null;
      select = nav.querySelector?.(
        '[data-manaba-ext-field="page-select"]',
      ) as HTMLSelectElement | null;
      nextLink = nav.querySelector?.('[data-manaba-ext-field="next"]') as HTMLElement | null;
    } else {
      nav = this.doc.createElement("nav");
      nav.setAttribute("aria-label", this.#label("navAriaLabel", "コンテンツ前後ナビ"));
      prevLink = this.doc.createElement("a");
      prevLink.dataset.manabaExtField = "prev";
      const jumpLabel = this.doc.createElement("label");
      select = this.doc.createElement("select");
      select.dataset.manabaExtField = "page-select";
      jumpLabel.appendChild(select);
      nextLink = this.doc.createElement("a");
      nextLink.dataset.manabaExtField = "next";
      nav.appendChild(prevLink);
      nav.appendChild(jumpLabel);
      nav.appendChild(nextLink);
    }
    if (!nav || !prevLink || !select || !nextLink) return null;

    nav.dataset.manabaExtContentNav = "";
    nav.dataset.state = "ready";

    this.#applyNeighborLink(prevLink, neighbors.prev, this.#label("prevLabel", "← 前のページ"));
    this.#applyNeighborLink(nextLink, neighbors.next, this.#label("nextLabel", "次のページ →"));

    if (typeof select.replaceChildren === "function") {
      select.replaceChildren();
    } else {
      while (select.firstChild) select.removeChild(select.firstChild);
    }
    for (const entry of entries) {
      const option = this.doc.createElement("option");
      option.value = this.#resolveHref(entry.href);
      option.textContent = entry.title || entry.href;
      if (neighbors.current && entry === neighbors.current) {
        option.selected = true;
      }
      select.appendChild(option);
    }
    select.value = neighbors.current ? this.#resolveHref(neighbors.current.href) : "";
    select.setAttribute("aria-label", this.#label("jumpLabel", "ページを選択"));
    select.addEventListener("change", () => {
      const target = select.value;
      if (!target) return;
      if (typeof this.loc?.assign === "function") {
        this.loc.assign(target);
      } else if (this.loc) {
        this.loc.href = target;
      }
    });

    return nav;
  }

  /**
   * 前後リンクへラベル・href・無効状態を適用する
   */
  #applyNeighborLink(link: HTMLElement, target: { href: string } | null, label: string): void {
    link.textContent = label;
    if (target) {
      link.dataset.state = "ready";
      link.removeAttribute("aria-disabled");
      link.setAttribute("href", this.#resolveHref(target.href));
    } else {
      link.dataset.state = "disabled";
      link.setAttribute("aria-disabled", "true");
      link.removeAttribute("href");
    }
  }

  /**
   * テンプレートをクローンする（uiManager.templatesRoot 優先、documentRef フォールバック）
   */
  #cloneTemplate(selector: string): Element | null {
    for (const rootEl of [this.ui?.templatesRoot, this.doc]) {
      const template = rootEl?.querySelector?.(selector) as HTMLTemplateElement | null | undefined;
      const first = template?.content?.firstElementChild;
      if (first && typeof first.cloneNode === "function") {
        return first.cloneNode(true) as Element;
      }
    }
    return null;
  }

  #removeNavs(): void {
    for (const nav of this.injectedNavs) {
      nav?.remove?.();
    }
    this.injectedNavs = [];
    this.doc?.querySelectorAll?.("[data-manaba-ext-content-nav]")?.forEach?.((nav) => {
      nav.remove?.();
    });
  }

  /**
   * 相対 href を絶対 URL に解決する
   */
  #resolveHref(href: string): string {
    try {
      return new URL(href, this.loc?.href).href;
    } catch {
      return String(href ?? "");
    }
  }

  /**
   * config 由来のラベルを取得する
   */
  #label(key: string, fallback: string): string {
    const fromNav = this.config?.contentNav?.[key];
    if (typeof fromNav === "string" && fromNav) return fromNav;
    const fromUi = this.config?.ui?.[key];
    if (typeof fromUi === "string" && fromUi) return fromUi;
    return fallback;
  }

  /**
   * アンカー一覧からエントリを組み立てる
   */
  static #entriesFromAnchors(anchors: ArrayLike<Element>): ContentListEntry[] {
    const entries: ContentListEntry[] = [];
    for (let i = 0; i < anchors.length; i++) {
      const anchor = anchors[i];
      const href = String(anchor.getAttribute?.("href") ?? "").trim();
      if (!href.startsWith("page_")) continue;
      entries.push({
        href,
        title: String(anchor.textContent ?? "").trim(),
      });
    }
    return entries;
  }

  /**
   * DOMParser が無い環境向けの文字列解析フォールバック
   */
  static #extractContentListByRegex(source: string): ContentListEntry[] {
    const entries: ContentListEntry[] = [];
    const cellPattern = /<td[^>]*class="[^"]*about-contents[^"]*"[^>]*>([\s\S]*?)<\/td>/gi;
    for (const cellMatch of source.matchAll(cellPattern)) {
      const anchorMatch = cellMatch[1].match(/<a[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/i);
      if (!anchorMatch) continue;
      const href = anchorMatch[1].trim();
      if (!href.startsWith("page_")) continue;
      const title = ManabaContentNavigator.#decodeEntities(
        anchorMatch[2].replace(/<[^>]*>/g, ""),
      ).trim();
      entries.push({ href, title });
    }
    return entries;
  }

  /**
   * 代表的な HTML エンティティをデコードする
   */
  static #decodeEntities(text: string): string {
    return String(text ?? "")
      .replace(/&#x([0-9a-fA-F]+);/g, (_, hex: string) =>
        String.fromCodePoint(Number.parseInt(hex, 16)),
      )
      .replace(/&#(\d+);/g, (_, code: string) => String.fromCodePoint(Number(code)))
      .replace(/&lt;/g, "<")
      .replace(/&gt;/g, ">")
      .replace(/&quot;/g, '"')
      .replace(/&apos;/g, "'")
      .replace(/&nbsp;/g, " ")
      .replace(/&amp;/g, "&");
  }

  /**
   * コース一覧ページの URL を組み立てる
   */
  static #coursePageUrl(
    locationRef: { href?: string } | Location | null | undefined,
    courseId: string,
  ): string {
    try {
      const url = new URL(locationRef?.href ?? "https://cit.manaba.jp/ct/");
      return new URL(`/ct/course_${courseId}_page`, url.origin).href;
    } catch {
      return `https://cit.manaba.jp/ct/course_${courseId}_page`;
    }
  }

  /**
   * キャッシュからエントリを読み出す（メモリ優先、sessionStorage フォールバック）
   */
  static #readCache(key: string): ContentListEntry[] | null {
    const cached = memoryCache.get(key);
    if (cached) return cached;
    try {
      const raw = globalThis.sessionStorage?.getItem(key);
      if (raw) {
        const parsed: unknown = JSON.parse(raw);
        if (Array.isArray(parsed)) {
          const entries = parsed as ContentListEntry[];
          memoryCache.set(key, entries);
          return entries;
        }
      }
    } catch {
      // storage が利用できない環境ではメモリのみ使用する
    }
    return null;
  }

  /**
   * キャッシュへエントリを書き出す
   */
  static #writeCache(key: string, entries: ContentListEntry[]): void {
    memoryCache.set(key, entries);
    try {
      globalThis.sessionStorage?.setItem(key, JSON.stringify(entries));
    } catch {
      // storage が利用できない環境ではメモリのみ使用する
    }
  }
}
