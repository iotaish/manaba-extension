// content/news_reader.ts — manaba コースニュース（アナウンス）の未読一括既読化コントローラ

import { BrowserApi } from "../shared/browser_api.ts";
import type { ExtensionConfig, UserSettings } from "../types/config.ts";
import type { BackgroundRequestMessage, BackgroundResponse } from "../types/messages.ts";

const COURSE_LINK_RE = /^course_(\d+)$/;
const NEWS_PAGE_RE = /^course_(\d+)_news$/;
const NEWS_ITEM_RE = /^course_(\d+)_news_(\d+)$/;
const HOME_NEWS_ON_SRC_RE = /icon_coursenews_on\.png$/i;
const MAX_NEWS_PAGES = 50;
const MAX_PASSES_PER_COURSE = 10;
const DEFAULT_REQUEST_DELAY_MS = 100;

export interface NewsReadResult {
  total: number;
  succeeded: number;
  failed: number;
}

interface NewsEventLike {
  preventDefault?: () => void;
  stopPropagation?: () => void;
}

interface NewsElementLike {
  tagName?: string;
  type?: string;
  className?: string;
  classList?: { contains?(token: string): boolean };
  textContent?: string | null;
  title?: string;
  disabled?: boolean;
  href?: string;
  src?: string;
  alt?: string;
  dataset?: Record<string, string | undefined>;
  parentElement?: NewsElementLike | null;
  firstChild?: NewsElementLike | null;
  getAttribute?(name: string): string | null;
  setAttribute?(name: string, value: string): void;
  hasAttribute?(name: string): boolean;
  querySelector?(selector: string): NewsElementLike | null;
  querySelectorAll?(selector: string): Iterable<NewsElementLike>;
  closest?(selector: string): NewsElementLike | null;
  appendChild?(child: NewsElementLike): unknown;
  insertBefore?(node: NewsElementLike, ref: NewsElementLike | null): unknown;
  addEventListener?(type: string, handler: (event: NewsEventLike) => unknown): void;
  remove?(): void;
}

interface NewsDocumentLike {
  body?: Element | NewsElementLike | null;
  createElement?(tagName: string): NewsElementLike;
  querySelector?(selector: string): NewsElementLike | null;
  querySelectorAll?(selector: string): Iterable<NewsElementLike>;
}

interface NewsLocationLike {
  href?: string;
}

interface FetchResponseLike {
  ok: boolean;
  text?: () => Promise<string>;
}

export interface NewsReaderUiManagerLike {
  createNewsReadButton?: (label: string, title: string) => NewsElementLike;
  confirmAction?: (title: string, message: string) => Promise<boolean>;
  showToast?: (message: string, tone?: string) => void;
  showFormattedToast?: (
    template: string,
    vars: Record<string, string | number>,
    tone?: string,
  ) => void;
}

export interface ManabaNewsReaderOptions {
  documentRef?: NewsDocumentLike;
  locationRef?: NewsLocationLike;
  fetchImpl?: (url: string, init?: RequestInit) => Promise<FetchResponseLike>;
  requestDelayMs?: number;
  sendMessage?: (msg: BackgroundRequestMessage) => Promise<BackgroundResponse | undefined>;
}

interface NewsItemState {
  url: string;
  attempts: number;
  status: "pending" | "done" | "failed";
}

function uiText(
  config: Partial<ExtensionConfig> | null | undefined,
  key: string,
  fallback: string,
): string {
  const value = config?.ui?.[key];
  return typeof value === "string" && value ? value : fallback;
}

function pathnameSegment(urlLike: string): string {
  try {
    const parsed = new URL(String(urlLike || ""), "https://cit.manaba.jp/ct/");
    return parsed.pathname.split("/").filter(Boolean).pop() || "";
  } catch {
    return (
      String(urlLike || "")
        .split(/[?#/]/)
        .filter(Boolean)
        .pop() || ""
    );
  }
}

function parseCourseIdFromSegment(segment: string): string {
  const match = String(segment || "").match(/^course_(\d+)(?:_|$)/);
  return match ? match[1] : "";
}

function resolveUrl(href: string, baseHref: string): string {
  try {
    return new URL(String(href || ""), baseHref || "https://cit.manaba.jp/ct/").href;
  } catch {
    return "";
  }
}

function isUnreadNewsHref(href: string, baseHref: string, targetCourseId = ""): boolean {
  if (!href) return false;
  try {
    const parsed = new URL(String(href), baseHref || "https://cit.manaba.jp/ct/");
    const segment = parsed.pathname.split("/").filter(Boolean).pop() || "";
    const match = segment.match(NEWS_ITEM_RE);
    if (!match) return false;
    if (targetCourseId && match[1] !== String(targetCourseId)) return false;
    return true;
  } catch {
    return false;
  }
}

/**
 * コースニュース一覧・コースTOP HTML から未読ニュース URL を抽出する
 */
function extractUnreadNewsUrls(
  html: string,
  baseHref = "https://cit.manaba.jp/ct/",
  courseId = "",
): string[] {
  const urls: string[] = [];
  const seen = new Set<string>();
  const pushUrl = (rawHref: string) => {
    if (!isUnreadNewsHref(rawHref, baseHref, courseId)) return;
    const abs = resolveUrl(rawHref, baseHref);
    if (abs && !seen.has(abs)) {
      seen.add(abs);
      urls.push(abs);
    }
  };

  if (typeof DOMParser === "function") {
    const doc = new DOMParser().parseFromString(String(html || ""), "text/html");
    const anchors = doc.querySelectorAll('.unread a[href*="_news_"]');
    for (const anchor of anchors) {
      pushUrl(anchor.getAttribute?.("href") || (anchor as HTMLAnchorElement).href || "");
    }
    return urls;
  }

  const cellRe =
    /<(?:td|th|li|div)\b[^>]*\bclass\s*=\s*(["'])[^"']*\bunread\b[^"']*\1[^>]*>([\s\S]*?)<\/(?:td|th|li|div)>/gi;
  let cellMatch = cellRe.exec(String(html || ""));
  while (cellMatch !== null) {
    const inner = cellMatch[2] || "";
    const anchorRe = /<a\b[^>]*\bhref\s*=\s*(["'])([^"']+)\1[^>]*>/gi;
    let anchorMatch = anchorRe.exec(inner);
    while (anchorMatch !== null) {
      pushUrl(anchorMatch[2].replaceAll("&amp;", "&"));
      anchorMatch = anchorRe.exec(inner);
    }
    cellMatch = cellRe.exec(String(html || ""));
  }
  return urls;
}

/**
 * コースニュース一覧 HTML から次ページ以降（start > 1）の URL を抽出する
 */
function extractNextNewsPageUrls(html: string, baseHref: string, courseId: string): string[] {
  const urls: string[] = [];
  const seen = new Set<string>();
  const pushIfNext = (rawHref: string) => {
    if (!rawHref) return;
    try {
      const parsed = new URL(String(rawHref), baseHref || "https://cit.manaba.jp/ct/");
      const segment = parsed.pathname.split("/").filter(Boolean).pop() || "";
      const match = segment.match(NEWS_PAGE_RE);
      if (!match || (courseId && match[1] !== String(courseId))) return;
      const start = Number.parseInt(parsed.searchParams.get("start") || "", 10);
      if (!Number.isFinite(start) || start <= 1) return;
      parsed.searchParams.set("pagelen", "50");
      const normalized = parsed.href;
      if (!seen.has(normalized)) {
        seen.add(normalized);
        urls.push(normalized);
      }
    } catch {
      // ignore malformed href
    }
  };

  if (typeof DOMParser === "function") {
    const doc = new DOMParser().parseFromString(String(html || ""), "text/html");
    const anchors = doc.querySelectorAll('.navigator a[href*="start="], a[href*="start="]');
    for (const anchor of anchors) {
      pushIfNext(anchor.getAttribute?.("href") || (anchor as HTMLAnchorElement).href || "");
    }
    return urls;
  }

  const anchorRe = /<a\b[^>]*\bhref\s*=\s*(["'])([^"']*start=[^"']*)\1[^>]*>/gi;
  let match = anchorRe.exec(String(html || ""));
  while (match !== null) {
    pushIfNext(match[2].replaceAll("&amp;", "&"));
    match = anchorRe.exec(String(html || ""));
  }
  return urls;
}

/**
 * ホーム画面の未読ニュースアイコンから対象コース ID を抽出する
 */
function extractCourseIdFromNewsIcon(img: NewsElementLike | null | undefined): string {
  if (!img) return "";
  const containers = [
    img.closest?.("td"),
    img.closest?.("[onclick]"),
    img.closest?.("tr"),
    img.parentElement?.parentElement,
  ];
  for (const container of containers) {
    if (!container || typeof container.querySelectorAll !== "function") continue;
    const anchors = [...container.querySelectorAll("a[href]")];
    for (const anchor of anchors) {
      const segment = pathnameSegment(anchor.getAttribute?.("href") || anchor.href || "");
      const match = segment.match(COURSE_LINK_RE);
      if (match) return match[1];
    }
  }
  return "";
}

/**
 * コースニュース（アナウンス）の未読を一括既読化するクラス
 */
export class ManabaNewsReader {
  config: Partial<ExtensionConfig> | null | undefined;
  ui: NewsReaderUiManagerLike | null | undefined;
  doc: NewsDocumentLike | undefined;
  loc: NewsLocationLike | undefined;
  fetchImpl: ((url: string, init?: RequestInit) => Promise<FetchResponseLike>) | undefined;
  requestDelayMs: number;
  sendMessage: (msg: BackgroundRequestMessage) => Promise<BackgroundResponse | undefined>;
  enabled: boolean;
  busy: boolean;
  observer: MutationObserver | null;
  scanTimer: ReturnType<typeof globalThis.setTimeout> | null;

  constructor(
    config: Partial<ExtensionConfig> | null | undefined,
    uiManager: NewsReaderUiManagerLike | null | undefined,
    options: ManabaNewsReaderOptions = {},
  ) {
    this.config = config;
    this.ui = uiManager;
    this.doc = options.documentRef || globalThis.document;
    this.loc = options.locationRef || globalThis.location;
    this.fetchImpl = options.fetchImpl || globalThis.fetch?.bind(globalThis);
    this.requestDelayMs =
      typeof options.requestDelayMs === "number"
        ? options.requestDelayMs
        : DEFAULT_REQUEST_DELAY_MS;
    this.sendMessage =
      options.sendMessage || ((msg) => BrowserApi.sendMessage<BackgroundResponse>(msg));
    this.enabled = true;
    this.busy = false;
    this.observer = null;
    this.scanTimer = null;
  }

  init(settings: Partial<UserSettings> = {}): void {
    this.enabled = Boolean(settings.newsBulkReadEnabled ?? true);
    if (!this.enabled) return;
    this.scan();
    this.#startObserver();
  }

  updateSettings(settings: Partial<UserSettings> = {}): void {
    const prevEnabled = this.enabled;
    this.enabled = Boolean(settings.newsBulkReadEnabled ?? true);
    if (!this.enabled) {
      this.#stopObserver();
      this.removeInjectedButtons();
    } else if (!prevEnabled) {
      this.scan();
      this.#startObserver();
    }
  }

  destroy(): void {
    this.#stopObserver();
    this.removeInjectedButtons();
  }

  #startObserver(): void {
    if (this.observer || typeof MutationObserver !== "function" || !this.doc?.body) return;
    this.observer = new MutationObserver((mutations) => {
      if (!this.enabled) return;
      const hasExternal = mutations.some((m) => ManabaNewsReader.#hasExternalNodes(m.addedNodes));
      if (!hasExternal) return;
      if (this.scanTimer !== null) return;
      this.scanTimer = globalThis.setTimeout(() => {
        this.scanTimer = null;
        if (this.enabled) this.scan();
      }, 150);
    });
    this.observer.observe(this.doc.body as Node, { childList: true, subtree: true });
  }

  #stopObserver(): void {
    if (this.scanTimer !== null) {
      globalThis.clearTimeout(this.scanTimer);
      this.scanTimer = null;
    }
    this.observer?.disconnect();
    this.observer = null;
  }

  static #hasExternalNodes(nodeList: ArrayLike<Node> | null | undefined): boolean {
    if (!nodeList || nodeList.length === 0) return false;
    for (let i = 0; i < nodeList.length; i++) {
      const node = nodeList[i] as {
        nodeType?: number;
        dataset?: Record<string, string>;
        hasAttribute?: (name: string) => boolean;
      };
      if (node?.nodeType !== 1) continue;
      if (
        !node.dataset?.manabaExtAction &&
        !node.dataset?.manabaExtDialog &&
        !node.hasAttribute?.("data-manaba-ext-toast-region")
      ) {
        return true;
      }
    }
    return false;
  }

  removeInjectedButtons(): void {
    for (const el of this.doc?.querySelectorAll?.('[data-manaba-ext-action="news-mark-read"]') ||
      []) {
      el.remove?.();
    }
  }

  #baseHref(): string {
    const href = this.loc?.href || "";
    return /^https?:/i.test(href) ? href : "https://cit.manaba.jp/ct/";
  }

  #pageSegment(): string {
    return pathnameSegment(this.#baseHref());
  }

  /**
   * 現在のページ種別に応じて「すべて既読」ボタンを注入する
   */
  scan(): void {
    if (!this.enabled || typeof this.doc?.querySelectorAll !== "function") return;
    const segment = this.#pageSegment();

    if (NEWS_PAGE_RE.test(segment)) {
      const courseId = parseCourseIdFromSegment(segment);
      this.#injectOnNewsListPage(courseId);
      return;
    }

    if (COURSE_LINK_RE.test(segment)) {
      const courseId = parseCourseIdFromSegment(segment);
      this.#injectOnCourseTopPage(courseId);
      return;
    }

    if (segment === "home" || segment.startsWith("home_")) {
      this.#injectOnHomePage();
    }
  }

  #createButton(label: string, title: string): NewsElementLike | null {
    if (typeof this.ui?.createNewsReadButton === "function") {
      return this.ui.createNewsReadButton(label, title);
    }
    const btn = this.doc?.createElement?.("button");
    if (!btn) return null;
    btn.type = "button";
    btn.className = "manaba-ext-news-read-btn";
    if (btn.dataset) {
      btn.dataset.manabaExtAction = "news-mark-read";
      btn.dataset.state = "ready";
    }
    btn.textContent = label;
    btn.title = title;
    return btn;
  }

  #injectOnNewsListPage(courseId: string): void {
    if (!courseId || !this.doc?.querySelector) return;
    const hasUnread = Boolean(
      this.doc.querySelector('.unread a[href*="_news_"]') ||
        this.doc.querySelector('td.unread:not([data-manaba-ext-news-read="true"])'),
    );
    const hasPager = Boolean(this.doc.querySelector('.navigator a[href*="start="]'));
    if (!hasUnread && !hasPager) return;

    const host = this.doc.querySelector(".rightmostbutton-in-h1") || this.doc.querySelector("h1");
    if (!host || host.querySelector?.('[data-manaba-ext-action="news-mark-read"]')) return;

    const label = uiText(this.config, "newsBulkReadButtonLabel", "未読ニュースをすべて既読");
    const title = uiText(
      this.config,
      "newsBulkReadButtonTitle",
      "このコースの未読ニュースを巡回して既読にします",
    );
    const btn = this.#createButton(label, title);
    if (!btn) return;
    if (btn.dataset) btn.dataset.manabaExtCourseId = courseId;
    btn.addEventListener?.("click", (event) => {
      event.preventDefault?.();
      event.stopPropagation?.();
      void this.#onCourseBulkReadClick(courseId, btn);
    });

    if (host.classList?.contains?.("rightmostbutton-in-h1") && host.firstChild) {
      host.insertBefore?.(btn, host.firstChild);
    } else if (typeof host.appendChild === "function") {
      host.appendChild(btn);
    }
  }

  #injectOnCourseTopPage(courseId: string): void {
    if (!courseId || !this.doc?.querySelector) return;
    const groupList = this.doc.querySelector(".groupnewslist");
    if (!groupList) return;
    const hasUnread = Boolean(groupList.querySelector?.('.unread a[href*="_news_"]'));
    if (!hasUnread) return;

    const cardBody = groupList.closest?.(".info-list-card-body") || groupList.parentElement;
    const host = cardBody?.querySelector?.(".showmore") || groupList.parentElement;
    if (!host || host.querySelector?.('[data-manaba-ext-action="news-mark-read"]')) return;

    const label = uiText(this.config, "newsBulkReadButtonShortLabel", "すべて既読");
    const title = uiText(
      this.config,
      "newsBulkReadButtonTitle",
      "このコースの未読ニュースを巡回して既読にします",
    );
    const btn = this.#createButton(label, title);
    if (!btn) return;
    if (btn.dataset) btn.dataset.manabaExtCourseId = courseId;
    btn.addEventListener?.("click", (event) => {
      event.preventDefault?.();
      event.stopPropagation?.();
      void this.#onCourseBulkReadClick(courseId, btn);
    });

    if (typeof host.appendChild === "function") {
      host.appendChild(btn);
    }
  }

  #injectOnHomePage(): void {
    if (!this.doc?.querySelectorAll || !this.doc?.querySelector) return;
    const icons = [...(this.doc.querySelectorAll("img") || [])].filter((img) =>
      HOME_NEWS_ON_SRC_RE.test(img.src || img.getAttribute?.("src") || ""),
    );
    if (icons.length === 0) return;

    const headerHeading =
      this.doc.querySelector(".my-infolist-header h2") ||
      this.doc.querySelector(".my-infolist-header");
    if (
      !headerHeading ||
      headerHeading.querySelector?.('[data-manaba-ext-action="news-mark-read"]')
    ) {
      return;
    }

    const label = uiText(this.config, "newsBulkReadButtonLabel", "未読ニュースをすべて既読");
    const title = uiText(
      this.config,
      "newsBulkReadHomeTitle",
      "未読ニュースアイコンのある全コースのニュースを巡回して既読にします",
    );
    const btn = this.#createButton(label, title);
    if (!btn) return;
    if (btn.dataset) btn.dataset.manabaExtScope = "home";
    btn.addEventListener?.("click", (event) => {
      event.preventDefault?.();
      event.stopPropagation?.();
      void this.#onHomeBulkReadClick(btn);
    });

    if (typeof headerHeading.appendChild === "function") {
      headerHeading.appendChild(btn);
    }
  }

  async #onCourseBulkReadClick(courseId: string, btn: NewsElementLike): Promise<void> {
    if (this.busy) return;
    const visibleUnread = [
      ...(this.doc?.querySelectorAll?.(
        '.unread:not([data-manaba-ext-news-read="true"]) a[href*="_news_"]',
      ) || []),
    ].length;
    if (visibleUnread > 0 && typeof this.ui?.confirmAction === "function") {
      const tpl = uiText(
        this.config,
        "newsBulkReadConfirmCourse",
        "このコースの未読ニュース（{count} 件以上）をすべて既読にしますか？",
      );
      const ok = await this.ui.confirmAction(
        uiText(this.config, "dialogTitle", "manaba Extension"),
        tpl.replaceAll("{count}", String(visibleUnread)),
      );
      if (!ok) return;
    }

    const prevText = btn.textContent;
    this.busy = true;
    btn.disabled = true;
    if (btn.dataset) btn.dataset.state = "loading";
    btn.textContent = uiText(this.config, "newsBulkReadLoadingLabel", "既読化中…");

    try {
      const result = await this.markCourseNewsRead(courseId);
      if (result.total === 0) {
        this.ui?.showToast?.(
          uiText(this.config, "newsBulkReadNoneNotice", "未読ニュースはありませんでした。"),
          "info",
        );
        btn.remove?.();
        return;
      }
      if (result.failed > 0) {
        this.ui?.showFormattedToast?.(
          uiText(
            this.config,
            "newsBulkReadErrorNotice",
            "一部のニュースを既読にできませんでした（{succeeded}/{total} 件完了）。",
          ),
          { succeeded: result.succeeded, total: result.total },
          "warning",
        );
        btn.disabled = false;
        if (btn.dataset) btn.dataset.state = "ready";
        btn.textContent = prevText;
      } else {
        this.ui?.showFormattedToast?.(
          uiText(this.config, "newsBulkReadDoneNotice", "{count} 件のニュースを既読にしました。"),
          { count: result.succeeded },
          "info",
        );
        btn.remove?.();
      }
    } finally {
      this.busy = false;
    }
  }

  async #onHomeBulkReadClick(btn: NewsElementLike): Promise<void> {
    if (this.busy) return;
    const courseIds = this.#collectHomeUnreadCourseIds();
    if (courseIds.length === 0) {
      this.ui?.showToast?.(
        uiText(this.config, "newsBulkReadNoneNotice", "未読ニュースはありませんでした。"),
        "info",
      );
      btn.remove?.();
      return;
    }

    if (typeof this.ui?.confirmAction === "function") {
      const tpl = uiText(
        this.config,
        "newsBulkReadConfirmHome",
        "未読ニュースがある {courseCount} コースの未読ニュースをすべて既読にしますか？",
      );
      const ok = await this.ui.confirmAction(
        uiText(this.config, "dialogTitle", "manaba Extension"),
        tpl.replaceAll("{courseCount}", String(courseIds.length)),
      );
      if (!ok) return;
    }

    const prevText = btn.textContent;
    this.busy = true;
    btn.disabled = true;
    if (btn.dataset) btn.dataset.state = "loading";
    btn.textContent = uiText(this.config, "newsBulkReadLoadingLabel", "既読化中…");

    try {
      let total = 0;
      let succeeded = 0;
      let failed = 0;
      for (const courseId of courseIds) {
        const res = await this.markCourseNewsRead(courseId);
        total += res.total;
        succeeded += res.succeeded;
        failed += res.failed;
      }
      if (total === 0) {
        this.ui?.showToast?.(
          uiText(this.config, "newsBulkReadNoneNotice", "未読ニュースはありませんでした。"),
          "info",
        );
        btn.remove?.();
      } else if (failed > 0) {
        this.ui?.showFormattedToast?.(
          uiText(
            this.config,
            "newsBulkReadErrorNotice",
            "一部のニュースを既読にできませんでした（{succeeded}/{total} 件完了）。",
          ),
          { succeeded, total },
          "warning",
        );
        btn.disabled = false;
        if (btn.dataset) btn.dataset.state = "ready";
        btn.textContent = prevText;
      } else {
        this.ui?.showFormattedToast?.(
          uiText(this.config, "newsBulkReadDoneNotice", "{count} 件のニュースを既読にしました。"),
          { count: succeeded },
          "info",
        );
        btn.remove?.();
      }
    } finally {
      this.busy = false;
    }
  }

  #collectHomeUnreadCourseIds(): string[] {
    const icons = [...(this.doc?.querySelectorAll?.("img") || [])].filter((img) =>
      HOME_NEWS_ON_SRC_RE.test(img.src || img.getAttribute?.("src") || ""),
    );
    const seen = new Set<string>();
    const ids: string[] = [];
    for (const img of icons) {
      const courseId = extractCourseIdFromNewsIcon(img);
      if (courseId && !seen.has(courseId)) {
        seen.add(courseId);
        ids.push(courseId);
      }
    }
    return ids;
  }

  /**
   * 指定コースの未読ニュースをすべて既読化する
   */
  async markCourseNewsRead(courseId: string): Promise<NewsReadResult> {
    const baseHref = this.#baseHref();
    const firstPageUrl = resolveUrl(`/ct/course_${courseId}_news?start=1&pagelen=50`, baseHref);
    const newsStates = new Map<string, NewsItemState>();
    let remainingUrls: string[] = [];

    for (let pass = 0; pass <= MAX_PASSES_PER_COURSE; pass++) {
      const scan = await this.#collectAllUnreadNewsUrls(courseId, firstPageUrl);
      if (!scan.ok) {
        for (const state of newsStates.values()) {
          if (state.status === "pending") {
            state.status = "failed";
          }
        }
        break;
      }

      const currentUrls = scan.urls;
      const activeSet = new Set(currentUrls);

      for (const state of newsStates.values()) {
        if (!activeSet.has(state.url) && state.status === "pending") {
          state.status = "done";
        }
      }

      const targets: NewsItemState[] = [];
      for (const url of currentUrls) {
        let state = newsStates.get(url);
        if (!state) {
          state = { url, attempts: 0, status: "pending" };
          newsStates.set(url, state);
        } else if (state.status === "pending" && state.attempts > 0) {
          // 1度 GET しても未読のまま残っている場合は失敗扱いとし無限ループを防ぐ
          state.status = "failed";
        }

        if (state.status === "pending" && pass < MAX_PASSES_PER_COURSE) {
          targets.push(state);
        } else if (state.status === "pending") {
          state.status = "failed";
        }
      }

      remainingUrls = currentUrls;
      if (targets.length === 0) break;

      for (const state of targets) {
        state.attempts += 1;
        const html = await this.#fetchHtml(state.url);
        if (!html) {
          state.status = "failed";
        }
        if (this.requestDelayMs > 0) {
          await new Promise((resolve) => globalThis.setTimeout(resolve, this.requestDelayMs));
        }
      }
    }

    let total = 0;
    let succeeded = 0;
    let failed = 0;
    for (const state of newsStates.values()) {
      total += 1;
      if (state.status === "done") {
        succeeded += 1;
      } else {
        failed += 1;
      }
    }

    if (failed === 0 && remainingUrls.length === 0) {
      this.#clearDomUnreadForCourse(courseId);
    }

    return { total, succeeded, failed };
  }

  async #collectAllUnreadNewsUrls(
    courseId: string,
    firstPageUrl: string,
  ): Promise<{ ok: boolean; urls: string[] }> {
    const baseHref = this.#baseHref();
    const queue = [firstPageUrl];
    const visitedPages = new Set<string>();
    const urls: string[] = [];
    const seenUnread = new Set<string>();
    let fetchedCount = 0;

    while (queue.length > 0 && visitedPages.size < MAX_NEWS_PAGES) {
      const pageUrl = queue.shift();
      if (!pageUrl || visitedPages.has(pageUrl)) continue;
      visitedPages.add(pageUrl);

      const html = await this.#fetchHtml(pageUrl);
      if (!html) {
        if (visitedPages.size === 1) {
          return { ok: false, urls: [] };
        }
        continue;
      }
      fetchedCount += 1;

      for (const unreadUrl of extractUnreadNewsUrls(html, baseHref, courseId)) {
        if (!seenUnread.has(unreadUrl)) {
          seenUnread.add(unreadUrl);
          urls.push(unreadUrl);
        }
      }

      for (const nextUrl of extractNextNewsPageUrls(html, baseHref, courseId)) {
        if (!visitedPages.has(nextUrl)) {
          queue.push(nextUrl);
        }
      }
    }

    return { ok: fetchedCount > 0, urls };
  }

  async #fetchHtml(url: string): Promise<string> {
    if (typeof this.fetchImpl === "function") {
      try {
        const response = await this.fetchImpl(url, {
          credentials: "include",
          cache: "no-store",
        });
        if (response?.ok && typeof response.text === "function") {
          const html = await response.text();
          if (html) return html;
        }
      } catch {
        // background フォールバックへ
      }
    }
    if (typeof this.sendMessage === "function") {
      try {
        const bgRes = await this.sendMessage({
          type: "FETCH_MANABA_HTML",
          url,
        });
        if (bgRes?.ok && typeof bgRes.html === "string" && bgRes.html) {
          return bgRes.html;
        }
      } catch {
        // ignore
      }
    }
    return "";
  }

  #clearDomUnreadForCourse(courseId: string): void {
    if (typeof this.doc?.querySelectorAll !== "function") return;
    const baseHref = this.#baseHref();

    // コースTOP / ニュース一覧の未読ニュース表示を既読スタイルへ切り替える
    for (const anchor of this.doc.querySelectorAll('.unread a[href*="_news_"]')) {
      const href = anchor.getAttribute?.("href") || anchor.href || "";
      if (!isUnreadNewsHref(href, baseHref, courseId)) continue;
      const container = anchor.closest?.(".unread") || anchor.parentElement;
      if (container?.dataset) {
        container.dataset.manabaExtNewsRead = "true";
      }
    }

    // ホーム画面の未読ニュースアイコンを既読アイコンへ切り替える
    for (const img of this.doc.querySelectorAll("img")) {
      const src = img.src || img.getAttribute?.("src") || "";
      if (!HOME_NEWS_ON_SRC_RE.test(src)) continue;
      if (extractCourseIdFromNewsIcon(img) !== String(courseId)) continue;
      const nextSrc = src.replace(/icon_coursenews_on\.png$/i, "icon_coursenews_off.png");
      img.src = nextSrc;
      if (typeof img.setAttribute === "function") {
        img.setAttribute("src", nextSrc);
      }
      img.alt = "";
      img.title = "";
    }
  }

  static extractUnreadNewsUrls(
    html: string,
    baseHref = "https://cit.manaba.jp/ct/",
    courseId = "",
  ): string[] {
    return extractUnreadNewsUrls(html, baseHref, courseId);
  }

  static extractNextNewsPageUrls(html: string, baseHref: string, courseId: string): string[] {
    return extractNextNewsPageUrls(html, baseHref, courseId);
  }

  static extractCourseIdFromNewsIcon(img: NewsElementLike | null | undefined): string {
    return extractCourseIdFromNewsIcon(img);
  }
}
