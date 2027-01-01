// background.ts — Service Worker / Background Script（設定初期化・.key 変換ブリッジ・ダウンロード監視）

import { BrowserApi } from "./shared/browser_api.ts";
import { ConfigLoader } from "./shared/config_loader.ts";
import { FilenameUtils } from "./shared/filename_utils.ts";
import { KeynoteConverter } from "./shared/key_converter.ts";
import type { ExtensionConfig, UserSettings } from "./types/config.ts";
import type {
  WebExtensionDownloadItem,
  WebExtensionHeadersDetails,
  WebExtensionMessageSender,
  WebExtensionTab,
  WebExtensionTabCreateOptions,
} from "./types/webextension.ts";

const HEADER_CACHE_TTL_MS = 60_000;
const BYPASS_CACHE_TTL_MS = 30_000;
const DOWNLOAD_MAX_AGE_MS = 60_000;
const HTML_CONTENT_TYPE_RE = /^\s*(?:text\/html|application\/xhtml\+xml)\b/i;
const HTML_DOC_PREFIX_RE = /^(?:<!doctype\s+html\b|<html\b)/i;

interface HeaderCacheEntry {
  filename: string;
  timestamp: number;
}

interface DownloadItemWithReferrer extends WebExtensionDownloadItem {
  referrer?: string;
}

/**
 * 拡張機能のバックグラウンド処理（ダウンロード検知・変換・メッセージ処理）を統括するクラス
 */
export class ManabaBackgroundService {
  converter: KeynoteConverter;
  headerFilenameByUrl: Map<string, HeaderCacheEntry>;
  bypassUrls: Map<string, number>;
  activeObjectUrls: Map<number, string>;
  activeTabObjectUrls: Map<number, string>;

  constructor() {
    this.converter = new KeynoteConverter();
    this.headerFilenameByUrl = new Map();
    this.bypassUrls = new Map();
    this.activeObjectUrls = new Map();
    this.activeTabObjectUrls = new Map();
  }

  init(): void {
    const api = BrowserApi.getRawApi();
    if (!api) return;

    api.runtime?.onInstalled?.addListener(() => {
      this.#ensureDefaultSettings().catch((err) => {
        console.error("[manaba-ext] Failed to initialize default settings:", err);
      });
    });

    api.runtime?.onMessage?.addListener((message, sender, sendResponse) => {
      this.#handleMessage(message, sender)
        .then((res) => sendResponse(res))
        .catch((err: unknown) => {
          sendResponse({
            ok: false,
            error: err instanceof Error ? err.message : String(err),
          });
        });
      return true;
    });

    api.webRequest?.onHeadersReceived?.addListener(
      (details) => this.#onHeadersReceived(details),
      { urls: ["https://*.manaba.jp/*"] },
      ["responseHeaders"],
    );

    api.downloads?.onCreated?.addListener((item) => {
      this.#onDownloadCreated(item as DownloadItemWithReferrer).catch((err) => {
        console.error("[manaba-ext] Download interception error:", err);
      });
    });

    api.downloads?.onChanged?.addListener((delta) => {
      if (delta.state?.current === "complete" || delta.state?.current === "interrupted") {
        const objectUrl = this.activeObjectUrls.get(delta.id);
        if (objectUrl && typeof URL.revokeObjectURL === "function") {
          URL.revokeObjectURL(objectUrl);
          this.activeObjectUrls.delete(delta.id);
        }
      }
    });

    api.tabs?.onRemoved?.addListener((tabId) => {
      const objectUrl = this.activeTabObjectUrls.get(tabId);
      if (objectUrl && typeof URL.revokeObjectURL === "function") {
        URL.revokeObjectURL(objectUrl);
        this.activeTabObjectUrls.delete(tabId);
      }
    });
  }

  async #ensureDefaultSettings(): Promise<void> {
    const config = await ConfigLoader.load();
    const current = await ConfigLoader.getSettings(config);
    await ConfigLoader.saveSettings(config, current);
  }

  #pruneExpiredMaps(): void {
    const now = Date.now();
    for (const [key, entry] of this.headerFilenameByUrl.entries()) {
      if (now - entry.timestamp > HEADER_CACHE_TTL_MS) {
        this.headerFilenameByUrl.delete(key);
      }
    }
    for (const [key, expiresAt] of this.bypassUrls.entries()) {
      if (now > expiresAt) {
        this.bypassUrls.delete(key);
      }
    }
  }

  #onHeadersReceived(details: WebExtensionHeadersDetails): void {
    this.#pruneExpiredMaps();
    const headers = details.responseHeaders || [];
    for (const header of headers) {
      if (String(header.name || "").toLowerCase() === "content-disposition") {
        const filename = FilenameUtils.extractFilenameFromContentDisposition(header.value || "");
        if (filename && FilenameUtils.isKeyFileNameOrUrl(filename)) {
          this.headerFilenameByUrl.set(details.url, {
            filename,
            timestamp: Date.now(),
          });
        }
      }
    }
  }

  async #handleMessage(
    message: Record<string, unknown>,
    sender: WebExtensionMessageSender,
  ): Promise<Record<string, unknown>> {
    const config: ExtensionConfig = await ConfigLoader.load();
    const hostPatternSource = config.manaba?.hostPattern || "\\.manaba\\.jp$";
    switch (message?.type) {
      case "GET_SETTINGS": {
        const settings = await ConfigLoader.getSettings(config);
        return { ok: true, settings };
      }
      case "SAVE_SETTINGS": {
        const partial = (message.settings as Partial<UserSettings> | undefined) || {};
        const settings = await ConfigLoader.saveSettings(config, partial);
        return { ok: true, settings };
      }
      case "MARK_BYPASS_DOWNLOAD": {
        this.#markBypassUrl(message.url);
        return { ok: true };
      }
      case "FETCH_MANABA_HTML": {
        const url = String(message.url || "");
        if (!url) return { ok: false, reason: "missing_url" };
        const response = await fetch(url, { credentials: "include", cache: "no-store" });
        if (!response.ok) {
          return { ok: false, reason: `bg_http_${response.status}` };
        }
        const html = await response.text();
        if (!html) {
          return { ok: false, reason: "bg_empty_response" };
        }
        return { ok: true, html };
      }
      case "FETCH_KEY_BYTES": {
        const url = String(message.url || "");
        if (!url) return { ok: false, reason: "missing_url" };
        const response = await fetch(url, { credentials: "include" });
        if (!response.ok) {
          return { ok: false, reason: `bg_http_${response.status}` };
        }
        const bytes = new Uint8Array(await response.arrayBuffer());
        if (bytes.length === 0) {
          return { ok: false, reason: "bg_empty_response" };
        }
        return {
          ok: true,
          bytesBase64: BrowserApi.bytesToBase64(bytes),
        };
      }
      case "CONVERT_KEY_BYTES": {
        const settings = await ConfigLoader.getSettings(config);
        const bytes = BrowserApi.base64ToBytes(String(message.bytesBase64 || ""));
        const result = await this.converter.convert(bytes, {
          filename: String(message.filename || "presentation.key"),
          converterEndpointUrl: String(settings.converterEndpointUrl || ""),
        });
        if (!result.ok || !result.pdfBytes) {
          return { ...result };
        }
        return {
          ok: true,
          source: result.source,
          pdfBase64: BrowserApi.bytesToBase64(result.pdfBytes),
        };
      }
      case "DOWNLOAD_CONVERTED_PDF": {
        const pdfBytes = BrowserApi.base64ToBytes(String(message.pdfBase64 || ""));
        const filename = FilenameUtils.toPdfFilename(
          String(message.filename || "presentation.key"),
        );
        const downloadId = await this.#saveBytesAsDownload(pdfBytes, filename, "application/pdf");
        return { ok: true, downloadId, filename };
      }
      case "DOWNLOAD_ORIGINAL_KEY": {
        const url = String(message.url || "");
        if (!url) return { ok: false, error: "missing_url" };
        this.#markBypassUrl(url);
        const downloadId = await BrowserApi.download({
          url,
          filename: message.filename ? String(message.filename) : undefined,
          conflictAction: "uniquify",
        });
        return { ok: true, downloadId, tabId: sender?.tab?.id };
      }
      case "DOWNLOAD_FILE": {
        const url = String(message.url || "");
        if (!url) return { ok: false, error: "missing_url" };
        const hostPattern = new RegExp(hostPatternSource, "i");
        if (!this.#isManabaUrl(url, hostPattern)) {
          return { ok: false, error: "unsupported_host" };
        }
        const headCheck = await this.#probeDownloadResponse(url);
        if (headCheck.isHtml) {
          return { ok: false, reason: "html_response" };
        }
        this.#markBypassUrl(url, headCheck.finalUrl);
        const requestedFilename = message.filename
          ? FilenameUtils.sanitizeFilename(String(message.filename)).filename || undefined
          : undefined;
        const downloadId = await BrowserApi.download({
          url,
          filename: requestedFilename,
          conflictAction: "uniquify",
        });
        return { ok: true, downloadId, tabId: sender?.tab?.id };
      }
      case "OPEN_BACKGROUND_TAB": {
        const url = String(message.url || "");
        if (!url) return { ok: false, error: "missing_url" };
        const hostPattern = new RegExp(hostPatternSource, "i");
        if (!this.#isManabaUrl(url, hostPattern, { allowBlob: true })) {
          return { ok: false, error: "unsupported_host" };
        }
        const tab = await this.#openBackgroundTab(url, sender);
        return { ok: true, tabId: tab?.id };
      }
      case "OPEN_CONVERTED_PDF_TAB": {
        const filename = FilenameUtils.toPdfFilename(
          String(message.filename || "presentation.key"),
        );
        if (typeof URL.createObjectURL === "function" && message.pdfBase64) {
          const pdfBytes = BrowserApi.base64ToBytes(String(message.pdfBase64));
          const blobUrl = URL.createObjectURL(
            new Blob([new Uint8Array(pdfBytes)], { type: "application/pdf" }),
          );
          try {
            const tab = await this.#openBackgroundTab(blobUrl, sender);
            if (typeof tab?.id === "number") {
              this.activeTabObjectUrls.set(tab.id, blobUrl);
            }
            return { ok: true, tabId: tab?.id, filename };
          } catch (err) {
            URL.revokeObjectURL?.(blobUrl);
            throw err;
          }
        }

        const blobUrl = String(message.blobUrl || "");
        if (!blobUrl) return { ok: false, error: "missing_blob_url" };
        const hostPattern = new RegExp(hostPatternSource, "i");
        if (!this.#isManabaUrl(blobUrl, hostPattern, { allowBlob: true })) {
          return { ok: false, error: "unsupported_host" };
        }
        const tab = await this.#openBackgroundTab(blobUrl, sender);
        return { ok: true, tabId: tab?.id, filename };
      }
      case "DOWNLOAD_BYTES": {
        const bytes = BrowserApi.base64ToBytes(String(message.bytesBase64 || ""));
        if (bytes.length === 0) {
          return { ok: false, error: "empty_bytes" };
        }
        const mimeType = String(
          message.mimeType || message.contentType || "application/octet-stream",
        );
        const rawName = String(message.filename || "download.bin");
        const safeFilename = FilenameUtils.sanitizeFilename(rawName, "").filename || "download.bin";
        const downloadId = await this.#saveBytesAsDownload(bytes, safeFilename, mimeType, "");
        return { ok: true, downloadId, filename: safeFilename };
      }
      case "OPEN_PREVIEW_HTML_TAB": {
        const html = String(message.html || "");
        if (!html) {
          return { ok: false, error: "empty_html" };
        }
        if (typeof URL.createObjectURL !== "function") {
          return { ok: false, reason: "blob_url_unavailable" };
        }
        const blobUrl = URL.createObjectURL(new Blob([html], { type: "text/html;charset=utf-8" }));
        try {
          const tab = await this.#openTab(blobUrl, sender, { active: true });
          if (typeof tab?.id === "number") {
            this.activeTabObjectUrls.set(tab.id, blobUrl);
          }
          return {
            ok: true,
            tabId: tab?.id,
            filename: String(message.filename || "preview.html"),
          };
        } catch (err) {
          URL.revokeObjectURL?.(blobUrl);
          throw err;
        }
      }
      default:
        return { ok: false, error: `Unknown message type: ${String(message?.type)}` };
    }
  }

  #markBypassUrl(...urls: unknown[]): void {
    const expiresAt = Date.now() + BYPASS_CACHE_TTL_MS;
    for (const candidate of urls) {
      const normalized = String(candidate || "");
      if (normalized) {
        this.bypassUrls.set(normalized, expiresAt);
      }
    }
  }

  #consumeBypassUrl(...urls: unknown[]): boolean {
    let matched = false;
    for (const candidate of urls) {
      const normalized = String(candidate || "");
      if (normalized && this.bypassUrls.has(normalized)) {
        this.bypassUrls.delete(normalized);
        matched = true;
      }
    }
    return matched;
  }

  static #isHtmlContentType(contentType: unknown): boolean {
    return HTML_CONTENT_TYPE_RE.test(String(contentType || ""));
  }

  static #looksLikeHtmlBytes(bytes: Uint8Array): boolean {
    if (!(bytes instanceof Uint8Array) || bytes.length === 0) {
      return false;
    }
    const headBytes = bytes.subarray(0, Math.min(bytes.length, 512));
    const headText = new TextDecoder("utf-8", { fatal: false })
      .decode(headBytes)
      .replace(/^\uFEFF/, "")
      .trimStart();
    return HTML_DOC_PREFIX_RE.test(headText);
  }

  static #isStaleDownloadItem(item: WebExtensionDownloadItem, nowMs = Date.now()): boolean {
    const rawStartTime = item?.startTime;
    if (rawStartTime === undefined || rawStartTime === null || rawStartTime === "") {
      return false;
    }
    const startedAtMs =
      typeof rawStartTime === "number" ? rawStartTime : Date.parse(String(rawStartTime));
    if (!Number.isFinite(startedAtMs)) {
      return false;
    }
    return nowMs - startedAtMs > DOWNLOAD_MAX_AGE_MS;
  }

  async #onDownloadCreated(item: DownloadItemWithReferrer): Promise<void> {
    this.#pruneExpiredMaps();
    const rawUrl = String(item?.url || "");
    const finalUrl = String(item?.finalUrl || "");
    const url = finalUrl || rawUrl;
    if (!url || url.startsWith("blob:") || url.startsWith("data:")) {
      return;
    }

    // 起動時のダウンロード履歴再通知（完了済み・中断済み・古い開始時刻）は絶対に再処理しない
    if (item?.state && item.state !== "in_progress") {
      return;
    }
    if (ManabaBackgroundService.#isStaleDownloadItem(item)) {
      return;
    }

    // 拡張機能自身が起動したダウンロードは再処理しない（SW再起動でbypassUrlsが消えても防止）
    const ownExtensionId = BrowserApi.getRawApi()?.runtime?.id;
    if (ownExtensionId && item?.byExtensionId && item.byExtensionId === ownExtensionId) {
      return;
    }

    // 拡張機能自身が起動したバイパス・フォールバックダウンロードは再処理しない
    if (this.#consumeBypassUrl(rawUrl, finalUrl)) {
      return;
    }

    // ログイン画面等の HTML レスポンスは .key 変換・再ダウンロード対象外にする
    if (ManabaBackgroundService.#isHtmlContentType(item?.mime)) {
      return;
    }

    const config = await ConfigLoader.load();
    const settings = await ConfigLoader.getSettings(config);
    if (!settings.alwaysConvertKeyToPdf) {
      return;
    }

    const hostPattern = new RegExp(config.manaba?.hostPattern || "\\.manaba\\.jp$", "i");
    const isFromManaba = this.#isManabaDownload(url, item.referrer, hostPattern);
    if (!isFromManaba) {
      return;
    }

    const headerEntry = this.headerFilenameByUrl.get(url) || this.headerFilenameByUrl.get(rawUrl);
    const candidateName =
      headerEntry?.filename || item.filename || FilenameUtils.extractFilenameFromUrl(url);
    if (
      !FilenameUtils.isKeyFileNameOrUrl(candidateName) &&
      !FilenameUtils.isKeyFileNameOrUrl(url)
    ) {
      return;
    }

    // 元の .key ダウンロードをキャンセルし、PDF へ変換して再保存する
    try {
      await BrowserApi.cancelDownload(item.id);
      await BrowserApi.eraseDownload({ id: item.id });
    } catch {
      // 既に完了していた場合等は続行
    }

    const sourceFilename = candidateName || "presentation.key";
    const pdfFilename = FilenameUtils.toPdfFilename(sourceFilename);

    try {
      const response = await fetch(url, { credentials: "include" });
      if (!response.ok) {
        throw new Error(`HTTP ${response.status}`);
      }
      const contentType = response.headers?.get?.("content-type") || "";
      if (ManabaBackgroundService.#isHtmlContentType(contentType)) {
        this.#notifyTab(item.tabId, {
          type: "KEY_CONVERT_STATUS",
          ok: false,
          reason: "html_response",
          filename: sourceFilename,
        });
        return;
      }
      const keyBytes = new Uint8Array(await response.arrayBuffer());
      if (ManabaBackgroundService.#looksLikeHtmlBytes(keyBytes)) {
        this.#notifyTab(item.tabId, {
          type: "KEY_CONVERT_STATUS",
          ok: false,
          reason: "html_response",
          filename: sourceFilename,
        });
        return;
      }
      const result = await this.converter.convert(keyBytes, {
        filename: sourceFilename,
        converterEndpointUrl: String(settings.converterEndpointUrl || ""),
      });

      if (result.ok && result.pdfBytes) {
        await this.#saveBytesAsDownload(result.pdfBytes, pdfFilename, "application/pdf");
        this.#notifyTab(item.tabId, {
          type: "KEY_CONVERT_STATUS",
          ok: true,
          source: result.source,
          filename: pdfFilename,
        });
        return;
      }

      this.#notifyTab(item.tabId, {
        type: "KEY_CONVERT_STATUS",
        ok: false,
        reason: result.reason,
        filename: sourceFilename,
      });

      if (settings.keepOriginalKeyOnFail) {
        this.#markBypassUrl(rawUrl, finalUrl);
        await BrowserApi.download({ url, conflictAction: "uniquify" });
      }
    } catch (err) {
      this.#notifyTab(item.tabId, {
        type: "KEY_CONVERT_STATUS",
        ok: false,
        reason: err instanceof Error ? err.message : String(err),
        filename: sourceFilename,
      });
      if (settings.keepOriginalKeyOnFail) {
        this.#markBypassUrl(rawUrl, finalUrl);
        await BrowserApi.download({ url, conflictAction: "uniquify" });
      }
    }
  }

  async #openBackgroundTab(
    url: string,
    sender: WebExtensionMessageSender,
  ): Promise<WebExtensionTab | undefined> {
    return await this.#openTab(url, sender, { active: false });
  }

  async #openTab(
    url: string,
    sender: WebExtensionMessageSender,
    options: { active?: boolean } = {},
  ): Promise<WebExtensionTab | undefined> {
    const active = Boolean(options.active);
    const createOptions: WebExtensionTabCreateOptions = { url, active };
    if (typeof sender?.tab?.id === "number" && sender.tab.id >= 0) {
      createOptions.openerTabId = sender.tab.id;
    }
    try {
      return await BrowserApi.createTab(createOptions);
    } catch (err) {
      if ("openerTabId" in createOptions) {
        return await BrowserApi.createTab({ url, active });
      }
      throw err;
    }
  }

  #isManabaUrl(url: string, hostPattern: RegExp, options: { allowBlob?: boolean } = {}): boolean {
    try {
      const parsed = new URL(url);
      if (/^https?:$/i.test(parsed.protocol)) {
        return hostPattern.test(parsed.hostname);
      }
      if (options.allowBlob && parsed.protocol === "blob:") {
        const inner = new URL(parsed.pathname);
        return /^https?:$/i.test(inner.protocol) && hostPattern.test(inner.hostname);
      }
      return false;
    } catch {
      return false;
    }
  }

  async #probeDownloadResponse(url: string): Promise<{ isHtml: boolean; finalUrl: string }> {
    try {
      const response = await fetch(url, { method: "HEAD", credentials: "include" });
      const contentType = response.headers?.get?.("content-type") || "";
      const contentDisposition = response.headers?.get?.("content-disposition") || "";
      const isAttachment = /^\s*attachment\b/i.test(contentDisposition);
      const isHtml = Boolean(
        response.ok && !isAttachment && ManabaBackgroundService.#isHtmlContentType(contentType),
      );
      return {
        isHtml,
        finalUrl: response.url || "",
      };
    } catch {
      // HEAD 非対応・一時的なネットワークエラー時は downloads API 側へ委ねる
      return { isHtml: false, finalUrl: "" };
    }
  }

  #isManabaDownload(url: string, referrer: string | undefined, hostPattern: RegExp): boolean {
    try {
      const parsed = new URL(url);
      if (hostPattern.test(parsed.hostname)) return true;
    } catch {
      // ignore
    }
    try {
      if (referrer) {
        const refParsed = new URL(referrer);
        if (hostPattern.test(refParsed.hostname)) return true;
      }
    } catch {
      // ignore
    }
    return false;
  }

  #notifyTab(tabId: number | undefined, payload: Record<string, unknown>): void {
    if (typeof tabId !== "number" || tabId < 0) return;
    const api = BrowserApi.getRawApi();
    try {
      Promise.resolve(api?.tabs?.sendMessage?.(tabId, payload)).catch(() => {
        // タブが閉じられている場合等は無視
      });
    } catch {
      // タブが閉じられている場合等は無視
    }
  }

  async #saveBytesAsDownload(
    bytes: Uint8Array,
    filename: string,
    mimeType: string,
    fallbackExt = ".pdf",
  ): Promise<number | undefined> {
    const defaultName = fallbackExt === ".pdf" ? "output.pdf" : "download.bin";
    const safeFilename =
      FilenameUtils.sanitizeFilename(filename, fallbackExt).filename || defaultName;
    // Firefox バックグラウンドは URL.createObjectURL を直接利用できる
    if (typeof URL.createObjectURL === "function") {
      const blob = new Blob([new Uint8Array(bytes)], { type: mimeType });
      const blobUrl = URL.createObjectURL(blob);
      const downloadId = await BrowserApi.download({
        url: blobUrl,
        filename: safeFilename,
        conflictAction: "uniquify",
      });
      if (typeof downloadId === "number") {
        this.activeObjectUrls.set(downloadId, blobUrl);
      }
      return downloadId;
    }

    // Chrome / Edge Service Worker は data: URL を使用
    const base64 = BrowserApi.bytesToBase64(bytes);
    const dataUrl = `data:${mimeType};base64,${base64}`;
    return await BrowserApi.download({
      url: dataUrl,
      filename: safeFilename,
      conflictAction: "uniquify",
    });
  }
}

if (!globalThis.__MANABA_EXT_TEST__) {
  const service = new ManabaBackgroundService();
  service.init();
}
