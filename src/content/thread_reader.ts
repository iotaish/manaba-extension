// content/thread_reader.ts — manaba 掲示板スレッドの未読通知一括既読化コントローラ

import { BrowserApi } from "../shared/browser_api.ts";
import type { ExtensionConfig, UserSettings } from "../types/config.ts";
import type { BackgroundRequestMessage, BackgroundResponse } from "../types/messages.ts";

const COURSE_LINK_RE = /^course_(\d+)$/;
const TOPICS_PAGE_RE = /^course_(\d+)_topics$/;
const THREAD_UNREAD_RE = /^course_(\d+)_topics_(\d+)_tflat$/;
const HOME_THREAD_ON_SRC_RE = /icon_coursethread_on\.png$/i;
const MAX_TOPICS_PAGES = 50;
const MAX_PASSES_PER_COURSE = 50;
const MAX_UNCOUNTED_ATTEMPTS = 3;
const THREAD_FETCH_PAGELEN = 50;
const DEFAULT_REQUEST_DELAY_MS = 100;

export interface ThreadReadResult {
  total: number;
  succeeded: number;
  failed: number;
}

export interface UnreadThreadEntry {
  url: string;
  unreadCount: number | null;
}

interface ThreadEventLike {
  preventDefault?: () => void;
  stopPropagation?: () => void;
}

interface ThreadElementLike {
  tagName?: string;
  type?: string;
  className?: string;
  textContent?: string | null;
  title?: string;
  disabled?: boolean;
  href?: string;
  src?: string;
  alt?: string;
  dataset?: Record<string, string | undefined>;
  parentElement?: ThreadElementLike | null;
  firstChild?: ThreadElementLike | null;
  getAttribute?(name: string): string | null;
  setAttribute?(name: string, value: string): void;
  hasAttribute?(name: string): boolean;
  querySelector?(selector: string): ThreadElementLike | null;
  querySelectorAll?(selector: string): Iterable<ThreadElementLike>;
  closest?(selector: string): ThreadElementLike | null;
  appendChild?(child: ThreadElementLike): unknown;
  insertBefore?(node: ThreadElementLike, ref: ThreadElementLike | null): unknown;
  addEventListener?(type: string, handler: (event: ThreadEventLike) => unknown): void;
  remove?(): void;
}

interface ThreadDocumentLike {
  body?: Element | ThreadElementLike | null;
  createElement?(tagName: string): ThreadElementLike;
  querySelector?(selector: string): ThreadElementLike | null;
  querySelectorAll?(selector: string): Iterable<ThreadElementLike>;
}

interface ThreadLocationLike {
  href?: string;
}

interface FetchResponseLike {
  ok: boolean;
  text?: () => Promise<string>;
}

export interface ThreadReaderUiManagerLike {
  createThreadReadButton?: (label: string, title: string) => ThreadElementLike;
  confirmAction?: (title: string, message: string) => Promise<boolean>;
  showToast?: (message: string, tone?: string) => void;
  showFormattedToast?: (
    template: string,
    vars: Record<string, string | number>,
    tone?: string,
  ) => void;
}

export interface ManabaThreadReaderOptions {
  documentRef?: ThreadDocumentLike;
  locationRef?: ThreadLocationLike;
  fetchImpl?: (url: string, init?: RequestInit) => Promise<FetchResponseLike>;
  requestDelayMs?: number;
  sendMessage?: (msg: BackgroundRequestMessage) => Promise<BackgroundResponse | undefined>;
}

interface ThreadItemState {
  url: string;
  lastCount: number | null;
  attempts: number;
  paginated: boolean;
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

function isUnreadThreadHref(href: string, baseHref: string, targetCourseId = ""): boolean {
  if (!href) return false;
  try {
    const parsed = new URL(String(href), baseHref || "https://cit.manaba.jp/ct/");
    const segment = parsed.pathname.split("/").filter(Boolean).pop() || "";
    const match = segment.match(THREAD_UNREAD_RE);
    if (!match) return false;
    if (targetCourseId && match[1] !== String(targetCourseId)) return false;
    return parsed.searchParams.get("action") === "tunread";
  } catch {
    return false;
  }
}

function withThreadPageLen(url: string, pageLen = THREAD_FETCH_PAGELEN): string {
  try {
    const parsed = new URL(String(url), "https://cit.manaba.jp/ct/");
    parsed.searchParams.set("pagelen", String(pageLen));
    return parsed.href;
  } catch {
    return String(url);
  }
}

function parseUnreadCountText(text: string): number | null {
  const cleaned = String(text || "")
    .replace(/\s+/g, " ")
    .trim();
  if (!/^\d+$/.test(cleaned)) return null;
  const value = Number.parseInt(cleaned, 10);
  return Number.isFinite(value) && value > 0 ? value : null;
}

/**
 * 掲示板スレッド一覧 HTML から未読スレッド情報（URL と未読件数）を抽出する
 */
function extractUnreadThreadEntries(
  html: string,
  baseHref = "https://cit.manaba.jp/ct/",
  courseId = "",
): UnreadThreadEntry[] {
  const entries: UnreadThreadEntry[] = [];
  const byUrl = new Map<string, UnreadThreadEntry>();
  const pushEntry = (rawHref: string, countText: string) => {
    if (!isUnreadThreadHref(rawHref, baseHref, courseId)) return;
    const abs = resolveUrl(rawHref, baseHref);
    if (!abs) return;
    const unreadCount = parseUnreadCountText(countText);
    const existing = byUrl.get(abs);
    if (!existing) {
      const entry: UnreadThreadEntry = { url: abs, unreadCount };
      byUrl.set(abs, entry);
      entries.push(entry);
    } else if (existing.unreadCount === null && unreadCount !== null) {
      existing.unreadCount = unreadCount;
    }
  };

  if (typeof DOMParser === "function") {
    const doc = new DOMParser().parseFromString(String(html || ""), "text/html");
    const anchors = doc.querySelectorAll('a[href*="action=tunread"]');
    for (const anchor of anchors) {
      const countEl = anchor.querySelector?.(".my-unreadcount");
      const countText = countEl?.textContent || anchor.textContent || "";
      pushEntry(
        anchor.getAttribute?.("href") || (anchor as HTMLAnchorElement).href || "",
        countText,
      );
    }
    return entries;
  }

  const anchorRe =
    /<a\b[^>]*\bhref\s*=\s*(["'])([^"']*action=tunread[^"']*)\1[^>]*>([\s\S]*?)<\/a>/gi;
  let match = anchorRe.exec(String(html || ""));
  while (match !== null) {
    const innerText = String(match[3] || "").replace(/<[^>]+>/g, " ");
    pushEntry(match[2].replaceAll("&amp;", "&"), innerText);
    match = anchorRe.exec(String(html || ""));
  }
  return entries;
}

/**
 * 掲示板スレッド一覧 HTML から未読スレッド URL（?action=tunread）を抽出する
 */
function extractUnreadThreadUrls(
  html: string,
  baseHref = "https://cit.manaba.jp/ct/",
  courseId = "",
): string[] {
  return extractUnreadThreadEntries(html, baseHref, courseId).map((entry) => entry.url);
}

/**
 * 掲示板スレッド一覧 HTML から次ページ以降（start > 1）の URL を抽出する
 */
function extractNextTopicPageUrls(html: string, baseHref: string, courseId: string): string[] {
  const urls: string[] = [];
  const seen = new Set<string>();
  const pushIfNext = (rawHref: string) => {
    if (!rawHref) return;
    try {
      const parsed = new URL(String(rawHref), baseHref || "https://cit.manaba.jp/ct/");
      const segment = parsed.pathname.split("/").filter(Boolean).pop() || "";
      const match = segment.match(TOPICS_PAGE_RE);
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
 * ホーム画面の未読スレッドアイコンから対象コース ID を抽出する
 */
function extractCourseIdFromThreadIcon(img: ThreadElementLike | null | undefined): string {
  if (!img) return "";
  const cell =
    img.closest?.("td") || img.closest?.("[onclick]") || img.parentElement?.parentElement;
  if (!cell || typeof cell.querySelectorAll !== "function") return "";
  const anchors = [...cell.querySelectorAll("a[href]")];
  for (const anchor of anchors) {
    const segment = pathnameSegment(anchor.getAttribute?.("href") || anchor.href || "");
    const match = segment.match(COURSE_LINK_RE);
    if (match) return match[1];
  }
  return "";
}

/**
 * コース掲示板およびホーム画面から未読スレッドを一括既読化するクラス
 */
export class ManabaThreadReader {
  config: Partial<ExtensionConfig> | null | undefined;
  ui: ThreadReaderUiManagerLike | null | undefined;
  doc: ThreadDocumentLike | undefined;
  loc: ThreadLocationLike | undefined;
  fetchImpl: ((url: string, init?: RequestInit) => Promise<FetchResponseLike>) | undefined;
  requestDelayMs: number;
  sendMessage: (msg: BackgroundRequestMessage) => Promise<BackgroundResponse | undefined>;
  enabled: boolean;
  busy: boolean;
  observer: MutationObserver | null;
  scanTimer: ReturnType<typeof globalThis.setTimeout> | null;

  constructor(
    config: Partial<ExtensionConfig> | null | undefined,
    uiManager: ThreadReaderUiManagerLike | null | undefined,
    options: ManabaThreadReaderOptions = {},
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
    this.enabled = Boolean(settings.threadBulkReadEnabled ?? true);
    if (!this.enabled) return;
    this.scan();
    this.#startObserver();
  }

  updateSettings(settings: Partial<UserSettings> = {}): void {
    const prevEnabled = this.enabled;
    this.enabled = Boolean(settings.threadBulkReadEnabled ?? true);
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
      const hasExternal = mutations.some((m) => ManabaThreadReader.#hasExternalNodes(m.addedNodes));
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
    for (const el of this.doc?.querySelectorAll?.('[data-manaba-ext-action="thread-mark-read"]') ||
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

    if (TOPICS_PAGE_RE.test(segment)) {
      const courseId = parseCourseIdFromSegment(segment);
      this.#injectOnTopicsPage(courseId);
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

  #createButton(label: string, title: string): ThreadElementLike | null {
    if (typeof this.ui?.createThreadReadButton === "function") {
      return this.ui.createThreadReadButton(label, title);
    }
    const btn = this.doc?.createElement?.("button");
    if (!btn) return null;
    btn.type = "button";
    btn.className = "manaba-ext-thread-read-btn";
    if (btn.dataset) {
      btn.dataset.manabaExtAction = "thread-mark-read";
      btn.dataset.state = "ready";
    }
    btn.textContent = label;
    btn.title = title;
    return btn;
  }

  #injectOnTopicsPage(courseId: string): void {
    if (!courseId || !this.doc?.querySelector) return;
    const hasUnread = Boolean(this.doc.querySelector('a[href*="action=tunread"]'));
    const hasPager = Boolean(this.doc.querySelector('.navigator a[href*="start="]'));
    if (!hasUnread && !hasPager) return;

    const host = this.doc.querySelector(".rightmostbutton-in-h1") || this.doc.querySelector("h1");
    if (!host || host.querySelector?.('[data-manaba-ext-action="thread-mark-read"]')) return;

    const label = uiText(this.config, "threadBulkReadButtonLabel", "未読スレッドをすべて既読");
    const title = uiText(
      this.config,
      "threadBulkReadButtonTitle",
      "このコースの未読スレッドを巡回して既読にします",
    );
    const btn = this.#createButton(label, title);
    if (!btn) return;
    if (btn.dataset) btn.dataset.manabaExtCourseId = courseId;
    btn.addEventListener?.("click", (event) => {
      event.preventDefault?.();
      event.stopPropagation?.();
      void this.#onCourseBulkReadClick(courseId, btn);
    });

    if (host.firstChild && typeof host.insertBefore === "function") {
      host.insertBefore(btn, host.firstChild);
    } else if (typeof host.appendChild === "function") {
      host.appendChild(btn);
    }
  }

  #injectOnCourseTopPage(courseId: string): void {
    if (!courseId || !this.doc?.querySelector) return;
    const groupList = this.doc.querySelector(".groupthreadlist");
    if (!groupList) return;
    const hasUnread = Boolean(groupList.querySelector?.('a[href*="action=tunread"]'));
    if (!hasUnread) return;

    const cardBody = groupList.closest?.(".info-list-card-body") || groupList.parentElement;
    const host = cardBody?.querySelector?.(".showmore") || groupList.parentElement;
    if (!host || host.querySelector?.('[data-manaba-ext-action="thread-mark-read"]')) return;

    const label = uiText(this.config, "threadBulkReadButtonShortLabel", "すべて既読");
    const title = uiText(
      this.config,
      "threadBulkReadButtonTitle",
      "このコースの未読スレッドを巡回して既読にします",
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
      HOME_THREAD_ON_SRC_RE.test(img.src || img.getAttribute?.("src") || ""),
    );
    if (icons.length === 0) return;

    const headerHeading =
      this.doc.querySelector(".my-infolist-header h2") ||
      this.doc.querySelector(".my-infolist-header");
    if (
      !headerHeading ||
      headerHeading.querySelector?.('[data-manaba-ext-action="thread-mark-read"]')
    ) {
      return;
    }

    const label = uiText(this.config, "threadBulkReadButtonLabel", "未読スレッドをすべて既読");
    const title = uiText(
      this.config,
      "threadBulkReadHomeTitle",
      "未読アイコンのある全コースのスレッドを巡回して既読にします",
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

  async #onCourseBulkReadClick(courseId: string, btn: ThreadElementLike): Promise<void> {
    if (this.busy) return;
    const visibleUnread = [...(this.doc?.querySelectorAll?.('a[href*="action=tunread"]') || [])]
      .length;
    if (visibleUnread > 0 && typeof this.ui?.confirmAction === "function") {
      const tpl = uiText(
        this.config,
        "threadBulkReadConfirmCourse",
        "このコースの未読スレッド（{count} 件以上）をすべて既読にしますか？",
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
    btn.textContent = uiText(this.config, "threadBulkReadLoadingLabel", "既読化中…");

    try {
      const result = await this.markCourseThreadsRead(courseId);
      if (result.total === 0) {
        this.ui?.showToast?.(
          uiText(this.config, "threadBulkReadNoneNotice", "未読スレッドはありませんでした。"),
          "info",
        );
        btn.remove?.();
        return;
      }
      if (result.failed > 0) {
        this.ui?.showFormattedToast?.(
          uiText(
            this.config,
            "threadBulkReadErrorNotice",
            "一部のスレッドを既読にできませんでした（{succeeded}/{total} 件完了）。",
          ),
          { succeeded: result.succeeded, total: result.total },
          "warning",
        );
        btn.disabled = false;
        if (btn.dataset) btn.dataset.state = "ready";
        btn.textContent = prevText;
      } else {
        this.ui?.showFormattedToast?.(
          uiText(this.config, "threadBulkReadDoneNotice", "{count} 件のスレッドを既読にしました。"),
          { count: result.succeeded },
          "info",
        );
        btn.remove?.();
      }
    } finally {
      this.busy = false;
    }
  }

  async #onHomeBulkReadClick(btn: ThreadElementLike): Promise<void> {
    if (this.busy) return;
    const courseIds = this.#collectHomeUnreadCourseIds();
    if (courseIds.length === 0) {
      this.ui?.showToast?.(
        uiText(this.config, "threadBulkReadNoneNotice", "未読スレッドはありませんでした。"),
        "info",
      );
      btn.remove?.();
      return;
    }

    if (typeof this.ui?.confirmAction === "function") {
      const tpl = uiText(
        this.config,
        "threadBulkReadConfirmHome",
        "未読スレッドがある {courseCount} コースの未読スレッドをすべて既読にしますか？",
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
    btn.textContent = uiText(this.config, "threadBulkReadLoadingLabel", "既読化中…");

    try {
      let total = 0;
      let succeeded = 0;
      let failed = 0;
      for (const courseId of courseIds) {
        const res = await this.markCourseThreadsRead(courseId);
        total += res.total;
        succeeded += res.succeeded;
        failed += res.failed;
      }
      if (total === 0) {
        this.ui?.showToast?.(
          uiText(this.config, "threadBulkReadNoneNotice", "未読スレッドはありませんでした。"),
          "info",
        );
        btn.remove?.();
      } else if (failed > 0) {
        this.ui?.showFormattedToast?.(
          uiText(
            this.config,
            "threadBulkReadErrorNotice",
            "一部のスレッドを既読にできませんでした（{succeeded}/{total} 件完了）。",
          ),
          { succeeded, total },
          "warning",
        );
        btn.disabled = false;
        if (btn.dataset) btn.dataset.state = "ready";
        btn.textContent = prevText;
      } else {
        this.ui?.showFormattedToast?.(
          uiText(this.config, "threadBulkReadDoneNotice", "{count} 件のスレッドを既読にしました。"),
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
      HOME_THREAD_ON_SRC_RE.test(img.src || img.getAttribute?.("src") || ""),
    );
    const seen = new Set<string>();
    const ids: string[] = [];
    for (const img of icons) {
      const courseId = extractCourseIdFromThreadIcon(img);
      if (courseId && !seen.has(courseId)) {
        seen.add(courseId);
        ids.push(courseId);
      }
    }
    return ids;
  }

  /**
   * 指定コースの未読スレッドをすべて既読化する
   */
  async markCourseThreadsRead(courseId: string): Promise<ThreadReadResult> {
    const baseHref = this.#baseHref();
    const firstPageUrl = resolveUrl(`/ct/course_${courseId}_topics?start=1&pagelen=50`, baseHref);
    const threadStates = new Map<string, ThreadItemState>();
    let remainingEntries: UnreadThreadEntry[] = [];

    for (let pass = 0; pass <= MAX_PASSES_PER_COURSE; pass++) {
      const scan = await this.#collectAllUnreadThreadEntries(courseId, firstPageUrl);
      if (!scan.ok) {
        for (const state of threadStates.values()) {
          if (state.status === "pending") {
            state.status = "failed";
          }
        }
        break;
      }
      const currentEntries = scan.entries;
      const activeUrlSet = new Set(currentEntries.map((entry) => entry.url));

      for (const state of threadStates.values()) {
        if (!activeUrlSet.has(state.url) && state.status === "pending") {
          state.status = "done";
        }
      }

      const targets: ThreadItemState[] = [];
      for (const entry of currentEntries) {
        let state = threadStates.get(entry.url);
        if (!state) {
          state = {
            url: entry.url,
            lastCount: entry.unreadCount,
            attempts: 0,
            paginated: false,
            status: "pending",
          };
          threadStates.set(entry.url, state);
        } else if (state.status === "pending") {
          // 既読化後も未読数が減っていない場合は無限ループを防ぐため失敗扱いとする
          if (
            entry.unreadCount !== null &&
            state.lastCount !== null &&
            entry.unreadCount >= state.lastCount
          ) {
            state.status = "failed";
          } else {
            state.lastCount = entry.unreadCount;
            if (
              entry.unreadCount === null &&
              (!state.paginated || state.attempts >= MAX_UNCOUNTED_ATTEMPTS)
            ) {
              state.status = "failed";
            }
          }
        }

        if (state.status === "pending" && pass < MAX_PASSES_PER_COURSE) {
          targets.push(state);
        } else if (state.status === "pending") {
          state.status = "failed";
        }
      }

      remainingEntries = currentEntries;
      if (targets.length === 0) break;

      for (const state of targets) {
        state.attempts += 1;
        const fetchUrl = withThreadPageLen(state.url, THREAD_FETCH_PAGELEN);
        const html = await this.#fetchHtml(fetchUrl);
        if (html) {
          if (/start=\d+/i.test(html)) {
            state.paginated = true;
          }
        } else {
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
    for (const state of threadStates.values()) {
      total += 1;
      if (state.status === "done") {
        succeeded += 1;
      } else {
        failed += 1;
      }
    }

    if (failed === 0 && remainingEntries.length === 0) {
      this.#clearDomUnreadForCourse(courseId);
    }

    return { total, succeeded, failed };
  }

  async #collectAllUnreadThreadEntries(
    courseId: string,
    firstPageUrl: string,
  ): Promise<{ ok: boolean; entries: UnreadThreadEntry[] }> {
    const baseHref = this.#baseHref();
    const queue = [firstPageUrl];
    const visitedPages = new Set<string>();
    const entries: UnreadThreadEntry[] = [];
    const seenUnread = new Set<string>();
    let fetchedCount = 0;

    while (queue.length > 0 && visitedPages.size < MAX_TOPICS_PAGES) {
      const pageUrl = queue.shift();
      if (!pageUrl || visitedPages.has(pageUrl)) continue;
      visitedPages.add(pageUrl);

      const html = await this.#fetchHtml(pageUrl);
      if (!html) {
        if (visitedPages.size === 1) {
          return { ok: false, entries: [] };
        }
        continue;
      }
      fetchedCount += 1;

      for (const entry of extractUnreadThreadEntries(html, baseHref, courseId)) {
        if (!seenUnread.has(entry.url)) {
          seenUnread.add(entry.url);
          entries.push(entry);
        }
      }

      for (const nextUrl of extractNextTopicPageUrls(html, baseHref, courseId)) {
        if (!visitedPages.has(nextUrl)) {
          queue.push(nextUrl);
        }
      }
    }

    return { ok: fetchedCount > 0, entries };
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

    // コース内 / スレッド一覧の未読リンク（?action=tunread）を消す
    for (const anchor of this.doc.querySelectorAll('a[href*="action=tunread"]')) {
      const href = anchor.getAttribute?.("href") || anchor.href || "";
      if (!isUnreadThreadHref(href, baseHref, courseId)) continue;
      anchor.remove?.();
    }

    // ホーム画面のスレッド未読アイコンを既読アイコンへ切り替える
    for (const img of this.doc.querySelectorAll("img")) {
      const src = img.src || img.getAttribute?.("src") || "";
      if (!HOME_THREAD_ON_SRC_RE.test(src)) continue;
      if (extractCourseIdFromThreadIcon(img) !== String(courseId)) continue;
      const nextSrc = src.replace(/icon_coursethread_on\.png$/i, "icon_coursethread_off.png");
      img.src = nextSrc;
      if (typeof img.setAttribute === "function") {
        img.setAttribute("src", nextSrc);
      }
      img.alt = "";
      img.title = "";
    }
  }

  static extractUnreadThreadUrls(
    html: string,
    baseHref = "https://cit.manaba.jp/ct/",
    courseId = "",
  ): string[] {
    return extractUnreadThreadUrls(html, baseHref, courseId);
  }

  static extractNextTopicPageUrls(html: string, baseHref: string, courseId: string): string[] {
    return extractNextTopicPageUrls(html, baseHref, courseId);
  }

  static extractCourseIdFromThreadIcon(img: ThreadElementLike | null | undefined): string {
    return extractCourseIdFromThreadIcon(img);
  }
}
