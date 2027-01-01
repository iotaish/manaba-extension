// content/text_preview_manager.ts — Markdown / コード / テキスト資料の安全プレビュー

import { BrowserApi } from "../shared/browser_api.ts";
import { MarkdownRenderer } from "../shared/markdown_renderer.ts";
import type { PreviewOpenMode, ResolvedTheme, UserSettings } from "../types/config.ts";
import type { BackgroundRequestMessage } from "../types/messages.ts";

const TARGET_EXTENSIONS = new Set([
  "md",
  "markdown",
  "txt",
  "js",
  "mjs",
  "ts",
  "tsx",
  "jsx",
  "py",
  "c",
  "cpp",
  "h",
  "java",
  "go",
  "rs",
  "rb",
  "php",
  "sh",
  "html",
  "htm",
  "css",
  "json",
  "yaml",
  "yml",
  "xml",
  "toml",
  "csv",
  "sql",
  "log",
]);

const DEFAULT_WINDOW_FEATURES =
  "toolbar=no,location=no,directories=no,status=no,menubar=no,scrollbars=yes,resizable=yes,width=1042,height=800";

type FetchLike = (input: string | URL | Request, init?: RequestInit) => Promise<Response>;

type OpenWindowLike = (url?: string | URL, target?: string, features?: string) => Window | null;

interface UiManagerLike {
  templatesRoot?: {
    querySelector?: (selector: string) => Element | null;
  } | null;
  showToast?: (message: string, tone?: string) => void;
  showFormattedToast?: (template: string, params?: Record<string, unknown>, tone?: string) => void;
}

export interface TextPreviewConfig {
  textPreview?: Record<string, string | undefined>;
  ui?: Record<string, unknown>;
}

export interface TextPreviewLocationLike {
  href: string;
}

export interface TextAttachmentAnchorLike {
  dataset?: DOMStringMap;
  href?: string;
  textContent?: string | null;
  parentElement?: Element | null;
  getAttribute?: (name: string) => string | null;
  closest?: (selector: string) => Element | null;
  insertAdjacentElement?: (position: InsertPosition, element: Element) => Element | null;
}

export interface ResolvedTextAttachment {
  url: string;
  filename: string;
}

export interface TextPreviewManagerOptions {
  documentRef?: Document;
  locationRef?: TextPreviewLocationLike;
  fetchImpl?: FetchLike;
  uiManager?: UiManagerLike | null;
  openWindow?: OpenWindowLike;
  sendMessage?: ((message: BackgroundRequestMessage) => Promise<unknown>) | null;
  windowFeatures?: string;
}

/**
 * テキスト系添付リンクへ安全なプレビューボタンを注入するクラス
 */
export class ManabaTextPreviewManager {
  static TARGET_EXTENSIONS = TARGET_EXTENSIONS;

  config: TextPreviewConfig;
  ui: UiManagerLike | null;
  doc: Document | undefined;
  loc: TextPreviewLocationLike | undefined;
  fetchImpl: FetchLike | undefined;
  openWindow: OpenWindowLike | undefined;
  sendMessage: ((message: BackgroundRequestMessage) => Promise<unknown>) | null;
  windowFeatures: string;
  enabled: boolean;
  previewOpenMode: PreviewOpenMode;
  previewTheme: ResolvedTheme;
  windowSeq: number;
  injectedButtons: HTMLButtonElement[];

  constructor(config: TextPreviewConfig, options: TextPreviewManagerOptions = {}) {
    this.config = config;
    this.ui = options.uiManager || null;
    this.doc = options.documentRef || globalThis.document;
    this.loc = options.locationRef || globalThis.location;
    this.fetchImpl = options.fetchImpl || globalThis.fetch?.bind(globalThis);
    this.openWindow = options.openWindow || globalThis.open?.bind(globalThis);
    this.sendMessage =
      "sendMessage" in options
        ? (options.sendMessage ?? null)
        : (message: BackgroundRequestMessage) => BrowserApi.sendMessage(message);
    this.windowFeatures = options.windowFeatures || DEFAULT_WINDOW_FEATURES;
    this.enabled = true;
    this.previewOpenMode = "tab";
    this.previewTheme = "light";
    this.windowSeq = 0;
    this.injectedButtons = [];
  }

  /**
   * 設定を適用してプレビューボタンを注入する
   */
  init(settings: Partial<UserSettings> = {}): void {
    this.#applySettings(settings);
    if (!this.enabled) return;
    this.injectButtons();
  }

  /**
   * 設定を更新する（OFF で注入済みボタンを削除）
   */
  updateSettings(settings: Partial<UserSettings> = {}): void {
    const wasEnabled = this.enabled;
    this.#applySettings(settings);
    if (!this.enabled) {
      this.removeButtons();
      return;
    }
    if (!wasEnabled) {
      this.injectButtons();
    }
  }

  destroy(): void {
    this.removeButtons();
  }

  /**
   * previewOpenMode を "tab" | "popup" に正規化する
   */
  static normalizePreviewOpenMode(value: string | null | undefined): PreviewOpenMode {
    return value === "popup" ? "popup" : "tab";
  }

  /**
   * ファイル名・URL から拡張子を取り出す
   */
  static detectExtension(filenameOrUrl: string | null | undefined): string {
    const clean = String(filenameOrUrl ?? "").split(/[?#]/)[0];
    let segment = clean.split("/").pop() || "";
    try {
      segment = decodeURIComponent(segment);
    } catch {
      // デコードできない場合は生のセグメントを使用する
    }
    const dotIndex = segment.lastIndexOf(".");
    if (dotIndex <= 0) return "";
    return segment.slice(dotIndex + 1).toLowerCase();
  }

  /**
   * プレビュー対象の拡張子かどうかを判定する（.pdf / .key は対象外）
   */
  static isTargetFilename(filenameOrUrl: string | null | undefined): boolean {
    return TARGET_EXTENSIONS.has(ManabaTextPreviewManager.detectExtension(filenameOrUrl));
  }

  /**
   * テキスト系添付アンカーを解決する（対象外は null）
   */
  static resolveTextAttachment(
    anchor: TextAttachmentAnchorLike | Element | null,
    baseHref: string,
  ): ResolvedTextAttachment | null {
    const candidate = anchor as TextAttachmentAnchorLike | null;
    if (!candidate || candidate.dataset?.manabaExtAction) return null;
    const rawHref = String(candidate.getAttribute?.("href") ?? candidate.href ?? "").trim();
    if (!rawHref || rawHref.startsWith("#") || /^(?:javascript|mailto|blob|data):/i.test(rawHref)) {
      return null;
    }
    let parsed: URL;
    try {
      parsed = new URL(rawHref, baseHref);
    } catch {
      return null;
    }
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return null;

    const downloadAttr = String(candidate.getAttribute?.("download") || "").trim();
    const urlFilename = ManabaTextPreviewManager.#filenameFromUrl(parsed);
    const text = String(candidate.textContent || "").trim();
    const candidates = [downloadAttr, urlFilename, text].filter(Boolean);
    const filename = candidates.find((item) => ManabaTextPreviewManager.isTargetFilename(item));
    if (!filename) return null;
    return { url: parsed.href.split("#")[0], filename };
  }

  /**
   * 同一コンテナ内に既存のプレビューコントロールがあるか確認する
   */
  static hasExistingPreviewControl(anchor: TextAttachmentAnchorLike | Element | null): boolean {
    const candidate = anchor as TextAttachmentAnchorLike | null;
    const container =
      candidate?.closest?.(
        ".inlineattachment, .inlineaf-description, .iadroppedfiles, .attachments, .pageattachments, li, td, p",
      ) || candidate?.parentElement;
    if (!container || typeof container.querySelector !== "function") return false;
    return Boolean(
      container.querySelector(
        '[data-manaba-ext-action="preview"], [data-manaba-ext-action="text-preview"]',
      ),
    );
  }

  /**
   * HTML ログイン応答かどうかを判定する（.html/.htm 自体は除外）
   */
  static isLoginHtmlResponse({
    contentType,
    bytes,
    filename,
  }: {
    contentType?: string;
    bytes?: Uint8Array;
    filename?: string;
  }): boolean {
    const lower = String(filename || "").toLowerCase();
    if (lower.endsWith(".html") || lower.endsWith(".htm")) return false;
    if (/text\/html/i.test(String(contentType || ""))) return true;
    if (!bytes || bytes.length === 0) return false;
    const head = new TextDecoder("utf-8", { fatal: false })
      .decode(bytes.subarray(0, 512))
      .trimStart();
    return /^<!doctype html/i.test(head) || /^<html[\s>]/i.test(head);
  }

  /**
   * 対象リンクへプレビューボタンを注入する（重複・既存コントロールは除外）
   */
  injectButtons(): void {
    if (!this.enabled || typeof this.doc?.querySelectorAll !== "function") return;
    const anchors = this.doc.querySelectorAll("a[href]");
    const baseHref = this.loc?.href || "https://cit.manaba.jp/ct/";
    const byUrl = new Map<
      string,
      { anchor: TextAttachmentAnchorLike; hasText: boolean; url: string; filename: string }
    >();

    for (let i = 0; i < anchors.length; i++) {
      const anchor = anchors[i] as TextAttachmentAnchorLike;
      const resolved = ManabaTextPreviewManager.resolveTextAttachment(anchor, baseHref);
      if (!resolved) continue;
      const hasText = Boolean(String(anchor.textContent || "").trim());
      const existing = byUrl.get(resolved.url);
      if (!existing || (!existing.hasText && hasText)) {
        byUrl.set(resolved.url, { anchor, hasText, ...resolved });
      }
    }

    for (const entry of byUrl.values()) {
      const { anchor, hasText, url, filename } = entry;
      // テキストを持たない画像だけの重複リンクは対象外
      if (!hasText) continue;
      if (anchor.dataset?.manabaExtTextPreviewBound === "true") continue;
      if (ManabaTextPreviewManager.hasExistingPreviewControl(anchor)) continue;

      const button = this.#buildButton(filename);
      if (!button) continue;
      if (anchor.dataset) anchor.dataset.manabaExtTextPreviewBound = "true";
      button.addEventListener("click", (event) => {
        event?.preventDefault?.();
        event?.stopPropagation?.();
        return this.openTextPreview(url, filename, button);
      });
      this.#placeButton(anchor, button);
      this.injectedButtons.push(button);
    }
  }

  /**
   * テキストファイルを取得して安全なプレビュー HTML を開く
   */
  async openTextPreview(
    url: string,
    filename: string,
    button: HTMLButtonElement | null = null,
  ): Promise<void> {
    if (button?.dataset?.state === "loading") return;
    const previousLabel = button?.textContent ?? "";
    if (button) {
      button.dataset.state = "loading";
      button.disabled = true;
    }
    try {
      const text = await this.#fetchTextFile(url, filename);
      if (text === null) {
        this.#notify(
          this.#label("loginMessage", "ログイン画面が返されたためプレビューを中止しました"),
          "warning",
        );
        return;
      }
      const kind = MarkdownRenderer.detectKind(filename);
      const html = MarkdownRenderer.buildPreviewHtmlDocument({
        filename,
        text,
        kind,
        theme: this.previewTheme,
      });
      if (this.previewOpenMode === "popup") {
        this.#openBlobWindow(
          html,
          `manaba_ext_text_preview_${++this.windowSeq}`,
          this.windowFeatures,
        );
      } else {
        const opened = await this.#openViaMessage(html, filename);
        if (!opened) {
          this.#openBlobWindow(html, "_blank");
        }
      }
    } catch {
      this.#notify(this.#label("errorMessage", "プレビューの表示に失敗しました"), "error");
    } finally {
      if (button) {
        button.dataset.state = "ready";
        button.disabled = false;
        button.textContent = previousLabel;
      }
    }
  }

  /**
   * 注入したボタンをすべて削除する
   */
  removeButtons(): void {
    for (const button of this.injectedButtons) {
      button?.remove?.();
    }
    this.injectedButtons = [];
    this.doc?.querySelectorAll?.('[data-manaba-ext-action="text-preview"]')?.forEach?.((el) => {
      el.remove?.();
    });
    this.doc?.querySelectorAll?.("[data-manaba-ext-text-preview-bound]")?.forEach?.((el) => {
      const htmlEl = el as HTMLElement;
      if (htmlEl.dataset) delete htmlEl.dataset.manabaExtTextPreviewBound;
    });
  }

  #applySettings(settings: Partial<UserSettings>): void {
    this.enabled = Boolean(settings.textPreviewEnabled ?? true);
    this.previewOpenMode = ManabaTextPreviewManager.normalizePreviewOpenMode(
      settings.previewOpenMode,
    );
    this.previewTheme = settings.textPreviewTheme === "dark" ? "dark" : "light";
  }

  /**
   * テキストファイルを取得する（HTML ログイン応答は null で中止）
   */
  async #fetchTextFile(url: string, filename: string): Promise<string | null> {
    if (typeof this.fetchImpl !== "function") return null;
    let response: Response;
    try {
      response = await this.fetchImpl(url, { credentials: "include" });
    } catch {
      return null;
    }
    if (!response?.ok) return null;
    let bytes: Uint8Array;
    try {
      bytes = new Uint8Array(await response.arrayBuffer());
    } catch {
      return null;
    }
    const contentType = String(response.headers?.get?.("content-type") || "");
    if (ManabaTextPreviewManager.isLoginHtmlResponse({ contentType, bytes, filename })) {
      return null;
    }
    return new TextDecoder("utf-8", { fatal: false }).decode(bytes);
  }

  /**
   * 背景送信でプレビュータブを開く（未対応・失敗時は false）
   */
  async #openViaMessage(html: string, filename: string): Promise<boolean> {
    if (typeof this.sendMessage !== "function") return false;
    try {
      const result = await this.sendMessage({
        type: "OPEN_PREVIEW_HTML_TAB",
        html,
        filename,
      });
      return result && typeof result === "object" && "ok" in result
        ? (result as { ok?: unknown }).ok !== false
        : true;
    } catch {
      return false;
    }
  }

  /**
   * Blob URL でプレビューウィンドウを開く
   */
  #openBlobWindow(html: string, name: string, features?: string): Window | null {
    if (typeof this.openWindow !== "function") return null;
    if (typeof globalThis.URL?.createObjectURL !== "function" || typeof Blob !== "function") {
      return null;
    }
    const blob = new Blob([html], { type: "text/html" });
    const objectUrl = globalThis.URL.createObjectURL(blob);
    return features ? this.openWindow(objectUrl, name, features) : this.openWindow(objectUrl, name);
  }

  /**
   * プレビューボタンを組み立てる（テンプレート優先、未読み込み時はフォールバック）
   */
  #buildButton(filename: string): HTMLButtonElement | null {
    if (typeof this.doc?.createElement !== "function") return null;
    const label = this.#label("buttonLabel", "テキスト表示");
    const titleTemplate = this.#label("buttonTitle", "{filename} を安全にプレビュー表示");
    let button = this.#cloneTemplate(
      "template.manaba-ext-text-preview-btn-tpl",
    ) as HTMLButtonElement | null;
    if (!button) {
      button = this.doc.createElement("button");
      button.type = "button";
    }
    button.dataset.manabaExtAction = "text-preview";
    button.dataset.state = "ready";
    button.textContent = label;
    button.title = titleTemplate.replaceAll("{filename}", filename);
    button.disabled = false;
    return button;
  }

  /**
   * ボタンをアンカーの直後（または説明ボックス内）へ配置する
   */
  #placeButton(anchor: TextAttachmentAnchorLike, button: HTMLButtonElement): void {
    const inlineContainer = anchor.closest?.(".inlineattachment");
    const descBox = anchor.closest?.(".file")
      ? inlineContainer?.querySelector?.(".inlineaf-description")
      : null;
    if (descBox && typeof descBox.appendChild === "function") {
      descBox.appendChild(button);
    } else if (typeof anchor.insertAdjacentElement === "function") {
      anchor.insertAdjacentElement("afterend", button);
    } else if (typeof anchor.parentElement?.appendChild === "function") {
      anchor.parentElement.appendChild(button);
    }
  }

  /**
   * トースト通知する
   */
  #notify(message: string, tone = "info"): void {
    if (typeof this.ui?.showToast === "function") {
      this.ui.showToast(message, tone);
    } else if (typeof this.ui?.showFormattedToast === "function") {
      this.ui.showFormattedToast(message, {}, tone);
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

  /**
   * config 由来のラベルを取得する
   */
  #label(key: string, fallback: string): string {
    const fromPreview = this.config?.textPreview?.[key];
    if (typeof fromPreview === "string" && fromPreview) return fromPreview;
    const fromUi = this.config?.ui?.[key];
    if (typeof fromUi === "string" && fromUi) return fromUi;
    return fallback;
  }

  /**
   * URL パスの最終セグメントからファイル名を取り出す
   */
  static #filenameFromUrl(parsedUrl: URL): string {
    try {
      const segment = parsedUrl.pathname.split("/").filter(Boolean).pop() || "";
      return decodeURIComponent(segment);
    } catch {
      return "";
    }
  }
}
