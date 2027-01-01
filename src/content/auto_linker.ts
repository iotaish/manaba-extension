// content/auto_linker.ts — 本文中のプレーンな URL を安全なリンクへ変換する自動リンク化
//
// https?:// のみを対象とし、javascript: / data: / file: 等の危険なスキームは
// 決してリンク化しない。生成するアンカーは createElement / createTextNode と
// textContent のみで組み立てる（innerHTML は使用しない）。

import type { ExtensionConfig, UserSettings } from "../types/config.ts";

// RFC 3986 の URL 文字集合に絞った候補正規表現。
// 非 ASCII（日本語など）は候補に含めないため「https://example.comです。」のような
// 日本語文でも URL の境界を正しく検出できる。
const URL_CANDIDATE_RE = /https?:\/\/[A-Za-z0-9\-._~:/?#[\]@!$&()*+,;=%]+/gi;

// 末尾から必ず取り除く句読点・記号（日本語の句読点・閉じ括弧＋ASCII 記号）
const TRAILING_PUNCTUATION = new Set([
  "。",
  "、",
  "！",
  "？",
  "）",
  "」",
  "』",
  "】",
  "〕",
  "〉",
  "》",
  "”",
  "’",
  "・",
  ".",
  ",",
  ";",
  ":",
  "!",
  "?",
]);

const CONTAINER_SELECTOR = [
  ".articletext",
  ".stdlist-report td",
  ".msg-text",
  ".thread-body",
  ".news-body",
  ".groupnewslist td",
  ".groupnewslist th",
  ".contentbody-l p",
  ".contentbody-l li",
].join(", ");

const SKIP_TAGS = new Set([
  "A",
  "TEXTAREA",
  "INPUT",
  "SELECT",
  "BUTTON",
  "SCRIPT",
  "STYLE",
  "NOSCRIPT",
  "CODE",
  "PRE",
  "TITLE",
  "OPTION",
]);

const AUTOLINK_ATTRIBUTE = "data-manaba-ext-autolink";
const OBSERVER_DEBOUNCE_MS = 150;

export interface ExtractedUrl {
  start: number;
  end: number;
  url: string;
  text: string;
}

interface AutoLinkNodeLike {
  nodeType?: number;
  nodeValue?: string | null;
  tagName?: string;
  className?: string;
  textContent?: string | null;
  parentNode?: AutoLinkNodeLike | null;
  parentElement?: AutoLinkNodeLike | null;
  childNodes?: ArrayLike<AutoLinkNodeLike>;
  getAttribute?(name: string): string | null;
  setAttribute?(name: string, value: string): void;
  insertBefore?(node: AutoLinkNodeLike, ref: AutoLinkNodeLike | null): unknown;
  removeChild?(node: AutoLinkNodeLike): unknown;
  normalize?(): void;
}

interface AutoLinkDocumentLike {
  documentElement?: AutoLinkNodeLike | null;
  body?: AutoLinkNodeLike | null;
  querySelectorAll?(selector: string): Iterable<AutoLinkNodeLike>;
  createElement?(tagName: string): AutoLinkNodeLike;
  createTextNode?(data: string): AutoLinkNodeLike;
}

export interface ManabaAutoLinkerOptions {
  documentRef?: AutoLinkDocumentLike;
  observerEnabled?: boolean;
}

function countChar(text: string, ch: string): number {
  let count = 0;
  for (const c of text) {
    if (c === ch) count++;
  }
  return count;
}

/**
 * URL 候補の末尾から句読点・過剰な閉じ括弧を取り除く。
 * 閉じ括弧 ) / ] は候補内の開き括弧より過剰な分だけトリムし、
 * 均衡している括弧（例: a_(b)）は保持する。
 */
function trimTrailingPunctuation(candidate: string): string {
  let url = candidate;
  while (url.length > 0) {
    const last = url[url.length - 1];
    if (TRAILING_PUNCTUATION.has(last)) {
      url = url.slice(0, -1);
      continue;
    }
    if (last === ")" || last === "]") {
      const open = last === ")" ? "(" : "[";
      if (countChar(url, last) > countChar(url, open)) {
        url = url.slice(0, -1);
        continue;
      }
    }
    break;
  }
  return url;
}

/**
 * 候補が有効な http(s) URL かを検証する。危険なスキームはここで弾かれる。
 */
function validateHttpUrl(candidate: string): string {
  try {
    const parsed = new URL(candidate);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return "";
    if (!parsed.hostname) return "";
    return candidate;
  } catch {
    return "";
  }
}

/**
 * プレーン URL の自動リンク化クラス。
 * 指定コンテナ内のテキストノードを走査し、安全な http(s) URL を
 * target="_blank" rel="noopener noreferrer" 付きのアンカーへ変換する。
 */
export class ManabaAutoLinker {
  config: Partial<ExtensionConfig> | null | undefined;
  doc: AutoLinkDocumentLike | undefined;
  observerEnabled: boolean;
  enabled: boolean;
  observer: MutationObserver | null;
  scanTimer: ReturnType<typeof globalThis.setTimeout> | null;

  constructor(config?: Partial<ExtensionConfig> | null, options: ManabaAutoLinkerOptions = {}) {
    this.config = config;
    this.doc = options.documentRef || globalThis.document;
    this.observerEnabled = options.observerEnabled ?? true;
    this.enabled = true;
    this.observer = null;
    this.scanTimer = null;
  }

  /**
   * テキスト内の安全な http(s) URL を検出する。
   */
  static extractUrlsFromText(text: string | null | undefined): ExtractedUrl[] {
    const source = String(text ?? "");
    if (!source) return [];
    const results: ExtractedUrl[] = [];
    for (const match of source.matchAll(URL_CANDIDATE_RE)) {
      const start = match.index;
      const trimmed = trimTrailingPunctuation(match[0]);
      if (!trimmed) continue;
      const url = validateHttpUrl(trimmed);
      if (!url) continue;
      results.push({ start, end: start + trimmed.length, url, text: trimmed });
    }
    return results;
  }

  init(settings: Partial<UserSettings> = {}): void {
    this.updateSettings(settings);
  }

  updateSettings(settings: Partial<UserSettings> = {}): void {
    this.enabled = Boolean(settings.autoLinkUrlsEnabled ?? true);
    if (this.enabled) {
      this.apply();
      this.#startObserver();
    } else {
      this.#stopObserver();
      this.#restoreAll();
    }
  }

  destroy(): void {
    this.enabled = false;
    this.#stopObserver();
    this.#restoreAll();
  }

  /**
   * 走査対象コンテナをすべて再走査して未リンクの URL を変換する。
   * 変換済みアンカーはスキップされるため冪等に実行できる。
   */
  apply(): void {
    if (!this.enabled || typeof this.doc?.querySelectorAll !== "function") return;
    const containers = this.doc.querySelectorAll(CONTAINER_SELECTOR);
    for (const container of containers) {
      this.#linkifyContainer(container);
    }
    // 自身の変換で生じた mutation レコードを破棄して無限ループを防ぐ
    this.observer?.takeRecords?.();
  }

  #linkifyContainer(container: AutoLinkNodeLike | null | undefined): void {
    if (!container) return;
    // コンテナ自身または祖先がスキップ対象なら処理しない
    for (
      let node: AutoLinkNodeLike | null | undefined = container;
      node && node.nodeType === 1;
      node = node.parentElement
    ) {
      if (ManabaAutoLinker.#isSkippedElement(node)) return;
    }
    const textNodes: AutoLinkNodeLike[] = [];
    this.#collectTextNodes(container, textNodes);
    for (const textNode of textNodes) {
      this.#linkifyTextNode(textNode);
    }
  }

  #collectTextNodes(node: AutoLinkNodeLike, out: AutoLinkNodeLike[]): void {
    const childNodes = node.childNodes;
    if (!childNodes) return;
    for (let i = 0; i < childNodes.length; i++) {
      const child = childNodes[i];
      if (child.nodeType === 3) {
        out.push(child);
      } else if (child.nodeType === 1) {
        if (ManabaAutoLinker.#isSkippedElement(child)) continue;
        this.#collectTextNodes(child, out);
      }
    }
  }

  static #isSkippedElement(el: AutoLinkNodeLike | null | undefined): boolean {
    if (el?.nodeType !== 1) return false;
    if (el.tagName && SKIP_TAGS.has(el.tagName)) return true;
    if (typeof el.getAttribute !== "function") return false;
    if (el.getAttribute("contenteditable") === "true") return true;
    if (el.getAttribute(AUTOLINK_ATTRIBUTE) === "true") return true;
    if (el.getAttribute("data-manaba-ext-ignore") === "true") return true;
    return false;
  }

  #linkifyTextNode(textNode: AutoLinkNodeLike): boolean {
    const text = textNode.nodeValue ?? "";
    if (!text) return false;
    const urls = ManabaAutoLinker.extractUrlsFromText(text);
    if (urls.length === 0) return false;
    const parent = textNode.parentNode;
    const doc = this.doc;
    if (
      !parent ||
      typeof parent.insertBefore !== "function" ||
      typeof doc?.createElement !== "function" ||
      typeof doc?.createTextNode !== "function"
    ) {
      return false;
    }

    let cursor = 0;
    for (const found of urls) {
      if (found.start > cursor) {
        parent.insertBefore(doc.createTextNode(text.slice(cursor, found.start)), textNode);
      }
      const anchor = doc.createElement("a");
      anchor.setAttribute?.("href", found.url);
      anchor.setAttribute?.("target", "_blank");
      anchor.setAttribute?.("rel", "noopener noreferrer");
      anchor.setAttribute?.(AUTOLINK_ATTRIBUTE, "true");
      anchor.className = "manaba-ext-autolink";
      anchor.textContent = found.text;
      parent.insertBefore(anchor, textNode);
      cursor = found.end;
    }
    if (cursor < text.length) {
      parent.insertBefore(doc.createTextNode(text.slice(cursor)), textNode);
    }
    parent.removeChild?.(textNode);
    return true;
  }

  /**
   * 生成したアンカーを元のテキストノードへ安全に復元する
   */
  #restoreAll(): void {
    const doc = this.doc;
    if (typeof doc?.querySelectorAll !== "function" || typeof doc?.createTextNode !== "function") {
      return;
    }
    const anchors = doc.querySelectorAll(`a[${AUTOLINK_ATTRIBUTE}="true"]`);
    for (const anchor of anchors) {
      const parent = anchor.parentNode;
      if (!parent || typeof parent.insertBefore !== "function") continue;
      parent.insertBefore(doc.createTextNode(anchor.textContent ?? ""), anchor);
      parent.removeChild?.(anchor);
      parent.normalize?.();
    }
  }

  #startObserver(): void {
    const target = this.doc?.documentElement || this.doc?.body;
    if (this.observer || !this.observerEnabled) return;
    if (typeof MutationObserver !== "function" || !target) return;
    this.observer = new MutationObserver((mutations) => {
      if (!this.enabled) return;
      const hasExternal = mutations.some((mutation) =>
        ManabaAutoLinker.#hasExternalNodes(mutation.addedNodes),
      );
      if (!hasExternal) return;
      if (this.scanTimer !== null) return;
      this.scanTimer = globalThis.setTimeout(() => {
        this.scanTimer = null;
        if (this.enabled) this.apply();
      }, OBSERVER_DEBOUNCE_MS);
    });
    this.observer.observe(target as Node, { childList: true, subtree: true });
  }

  #stopObserver(): void {
    if (this.scanTimer !== null) {
      globalThis.clearTimeout(this.scanTimer);
      this.scanTimer = null;
    }
    this.observer?.disconnect();
    this.observer = null;
  }

  /**
   * 追加ノードに「外部コンテンツ」があるかを判定する。
   * 自身が生成した自動リンクアンカーのみの mutation は無視する。
   */
  static #hasExternalNodes(nodeList: ArrayLike<Node> | null | undefined): boolean {
    if (!nodeList || nodeList.length === 0) return false;
    for (let i = 0; i < nodeList.length; i++) {
      const node = nodeList[i] as AutoLinkNodeLike;
      if (node?.nodeType === 3) {
        if ((node.nodeValue || "").trim() !== "") return true;
        continue;
      }
      if (node?.nodeType !== 1) continue;
      if (node.getAttribute?.(AUTOLINK_ATTRIBUTE) !== "true") return true;
    }
    return false;
  }
}
