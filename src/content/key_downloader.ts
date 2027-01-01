// content/key_downloader.ts — manaba 上の .key ファイルダウンロードを検知し PDF へ変換して保存

import { BrowserApi } from "../shared/browser_api.ts";
import { FilenameUtils } from "../shared/filename_utils.ts";
import { type FetchLike, KeynoteConverter } from "../shared/key_converter.ts";
import type { DownloadOpenMode, ExtensionConfig, UserSettings } from "../types/config.ts";
import type { BackgroundRequestMessage, BackgroundResponse } from "../types/messages.ts";
import type { ToastTone } from "./ui_manager.ts";

export interface KeyDownloaderUiLike {
  createPreviewButton?: (label?: string, title?: string) => HTMLButtonElement;
  showFormattedToast(
    templateText: string | undefined,
    vars?: Record<string, string | number>,
    tone?: ToastTone,
  ): void;
}

export interface KeyPreviewManagerLike {
  openPreviewWindow?: (url: string) => Window | null;
}

export interface ManabaKeyDownloaderOptions {
  documentRef?: Document;
  locationRef?: Location;
  fetchImpl?: FetchLike;
  previewManager?: KeyPreviewManagerLike | null;
  openWindow?: typeof globalThis.open;
  sendMessage?: (msg: BackgroundRequestMessage) => Promise<BackgroundResponse>;
}

export interface KeyConversionRecord {
  ok: boolean;
  pdfBytes?: Uint8Array;
  blobUrl?: string;
  source?: string;
  pdfFilename?: string;
  reason?: string;
}

export interface KeyDownloadResult {
  ok: boolean;
  filename?: string;
  source?: string;
  mode?: string;
  reason?: string;
}

interface PreviewButtonEntry {
  anchor: DomAnchorLike;
  button: HTMLButtonElement;
  hasText: boolean;
}

interface DomAnchorLike extends Element {
  href?: string;
  dataset?: DOMStringMap;
}

function getUiString(config: ExtensionConfig, key: string, fallback = ""): string {
  const value = config.ui?.[key];
  return typeof value === "string" ? value : fallback;
}

/**
 * <a> リンクからの .key ダウンロードをインターセプトし PDF 変換するクラス
 */
export class ManabaKeyDownloader {
  config: ExtensionConfig;
  ui: KeyDownloaderUiLike;
  doc: Document;
  loc: Location;
  fetchImpl: FetchLike | undefined;
  previewManager: KeyPreviewManagerLike | null;
  openWindow: typeof globalThis.open | undefined;
  sendMessage: (msg: BackgroundRequestMessage) => Promise<BackgroundResponse>;
  settings: Partial<UserSettings>;
  converter: KeynoteConverter;
  conversionCache: Map<string, Promise<KeyConversionRecord>>;
  resolvedCache: Map<string, KeyConversionRecord>;
  previewButtonsByUrl: Map<string, PreviewButtonEntry>;
  preloadQueue: Promise<void>;
  observer: MutationObserver | null;
  scanTimer: ReturnType<typeof globalThis.setTimeout> | null;
  domReadyBound: boolean;
  boundClickHandler: (event: MouseEvent) => void;
  boundDomReadyHandler: () => void;

  constructor(
    config: ExtensionConfig,
    uiManager: KeyDownloaderUiLike,
    options: ManabaKeyDownloaderOptions = {},
  ) {
    this.config = config;
    this.ui = uiManager;
    this.doc = options.documentRef || globalThis.document;
    this.loc = options.locationRef || globalThis.location;
    this.fetchImpl = options.fetchImpl || globalThis.fetch?.bind(globalThis);
    this.previewManager = options.previewManager || null;
    this.openWindow = options.openWindow || globalThis.open?.bind(globalThis);
    this.sendMessage =
      options.sendMessage || ((msg) => BrowserApi.sendMessage<BackgroundResponse>(msg));
    this.settings = { ...config.defaults };
    this.converter = new KeynoteConverter({ fetchImpl: this.fetchImpl });
    this.conversionCache = new Map();
    this.resolvedCache = new Map();
    this.previewButtonsByUrl = new Map();
    this.preloadQueue = Promise.resolve();
    this.observer = null;
    this.scanTimer = null;
    this.domReadyBound = false;
    this.boundClickHandler = (event) => this.#onDocumentClick(event);
    this.boundDomReadyHandler = () => {
      if (this.settings.alwaysConvertKeyToPdf) {
        this.preloadKeyLinks();
        this.#startObserver();
      }
    };
  }

  init(settings: Partial<UserSettings> = {}): void {
    this.settings = { ...this.config.defaults, ...settings };
    this.doc?.addEventListener("click", this.boundClickHandler, true);
    if (
      !this.domReadyBound &&
      this.doc?.readyState === "loading" &&
      typeof this.doc.addEventListener === "function"
    ) {
      this.domReadyBound = true;
      this.doc.addEventListener("DOMContentLoaded", this.boundDomReadyHandler, { once: true });
    }
    if (this.settings.alwaysConvertKeyToPdf) {
      this.preloadKeyLinks();
      this.#startObserver();
    }
  }

  updateSettings(settings: Partial<UserSettings> = {}): void {
    const prevEnabled = this.settings.alwaysConvertKeyToPdf;
    this.settings = { ...this.config.defaults, ...settings };
    if (!this.settings.alwaysConvertKeyToPdf) {
      this.#stopObserver();
      this.removeInjectedPreviewButtons();
    } else if (!prevEnabled) {
      this.preloadKeyLinks();
      this.#startObserver();
    }
  }

  destroy(): void {
    this.#stopObserver();
    this.doc?.removeEventListener("click", this.boundClickHandler, true);
    this.doc?.removeEventListener?.("DOMContentLoaded", this.boundDomReadyHandler);
    this.domReadyBound = false;
    this.removeInjectedPreviewButtons();
    for (const record of this.resolvedCache.values()) {
      if (record.blobUrl && typeof URL?.revokeObjectURL === "function") {
        URL.revokeObjectURL(record.blobUrl);
      }
    }
    this.resolvedCache.clear();
    this.conversionCache.clear();
    this.previewButtonsByUrl.clear();
  }

  #startObserver(): void {
    const target = this.doc?.documentElement || this.doc?.body;
    if (this.observer || typeof MutationObserver !== "function" || !target) return;
    this.observer = new MutationObserver((mutations) => {
      if (!this.settings.alwaysConvertKeyToPdf) return;
      const hasExternal = mutations.some((m) =>
        ManabaKeyDownloader.#hasExternalNodes(m.addedNodes),
      );
      if (!hasExternal) return;
      if (this.doc?.readyState === "loading") {
        this.preloadKeyLinks();
        return;
      }
      if (this.scanTimer !== null) return;
      this.scanTimer = globalThis.setTimeout(() => {
        this.scanTimer = null;
        if (this.settings.alwaysConvertKeyToPdf) {
          this.preloadKeyLinks();
        }
      }, 150);
    });
    this.observer.observe(target, { childList: true, subtree: true });
  }

  #stopObserver(): void {
    if (this.scanTimer !== null) {
      globalThis.clearTimeout(this.scanTimer);
      this.scanTimer = null;
    }
    this.observer?.disconnect();
    this.observer = null;
  }

  static #hasExternalNodes(nodeList: NodeList | null | undefined): boolean {
    if (!nodeList || nodeList.length === 0) return false;
    for (const node of nodeList) {
      if (node?.nodeType !== 1) continue;
      const el = node as HTMLElement;
      if (!el.dataset?.manabaExtAction && !el.dataset?.manabaExtDialog) {
        return true;
      }
    }
    return false;
  }

  removeInjectedPreviewButtons(): void {
    for (const el of this.doc?.querySelectorAll?.(
      '[data-manaba-ext-action="preview"]:not([data-manaba-ext-preview-kind="pdf"])',
    ) || []) {
      el.remove();
    }
    for (const el of this.doc?.querySelectorAll?.<HTMLElement>(
      "[data-manaba-ext-key-preview-bound]",
    ) || []) {
      delete el.dataset.manabaExtKeyPreviewBound;
    }
    this.previewButtonsByUrl.clear();
  }

  /**
   * ページ内の .key リンクを走査し、バックグラウンドで事前 PDF 変換してプレビューボタンを付与する
   */
  preloadKeyLinks(): void {
    if (!this.settings.alwaysConvertKeyToPdf || typeof this.doc?.querySelectorAll !== "function") {
      return;
    }

    const anchors = this.doc.querySelectorAll("a[href]");
    const baseHref = this.loc?.href || "https://cit.manaba.jp/ct/";
    const byUrl = new Map<string, { anchor: DomAnchorLike; filename: string; hasText: boolean }>();

    for (const rawAnchor of anchors) {
      const anchor = rawAnchor as DomAnchorLike;
      if (anchor.dataset?.manabaExtBypass === "true") continue;
      const filename = ManabaKeyDownloader.detectKeyFilename(anchor);
      if (!filename) continue;

      let normalizedUrl = "";
      try {
        normalizedUrl = new URL(anchor.getAttribute?.("href") || anchor.href || "", baseHref).href;
      } catch {
        continue;
      }

      const existing = byUrl.get(normalizedUrl);
      const hasText = Boolean(String(anchor.textContent || "").trim());
      if (!existing || (!existing.hasText && hasText)) {
        byUrl.set(normalizedUrl, { anchor, filename, hasText });
      }
    }

    for (const [url, entry] of byUrl.entries()) {
      const { anchor, filename, hasText } = entry;
      const tracked = this.previewButtonsByUrl.get(url);
      if (tracked && tracked.button?.isConnected !== false) {
        if (tracked.anchor === anchor) {
          if (!tracked.hasText && hasText) {
            tracked.hasText = true;
          }
          continue;
        }
        if (!tracked.hasText && hasText) {
          if (tracked.anchor?.dataset) {
            delete tracked.anchor.dataset.manabaExtKeyPreviewBound;
          }
          if (anchor.dataset) {
            anchor.dataset.manabaExtKeyPreviewBound = "true";
          }
          if (typeof anchor.insertAdjacentElement === "function") {
            anchor.insertAdjacentElement("afterend", tracked.button);
          }
          if (this.resolvedCache.get(url)?.ok && anchor.dataset) {
            anchor.dataset.manabaExtConvertedPdf = "true";
          }
          this.previewButtonsByUrl.set(url, {
            anchor,
            button: tracked.button,
            hasText: true,
          });
          continue;
        }
        if (tracked.hasText) {
          continue;
        }
      }
      if (anchor.dataset?.manabaExtKeyPreviewBound === "true") continue;
      if (anchor.dataset) anchor.dataset.manabaExtKeyPreviewBound = "true";

      const previewBtn = this.#createPreviewButton();
      if (typeof anchor.insertAdjacentElement === "function") {
        anchor.insertAdjacentElement("afterend", previewBtn);
      }
      this.previewButtonsByUrl.set(url, { anchor, button: previewBtn, hasText });

      const conversionPromise = this.#enqueuePreload(url, filename);
      previewBtn.addEventListener("click", () => {
        this.#handlePreviewButtonClick(url, filename, previewBtn);
      });

      conversionPromise.then((record) => {
        this.#syncPreviewButtonState(previewBtn, filename, record);
        const currentAnchor = this.previewButtonsByUrl.get(url)?.anchor || anchor;
        if (record.ok && currentAnchor?.dataset) {
          currentAnchor.dataset.manabaExtConvertedPdf = "true";
        }
      });
    }

    this.observer?.takeRecords?.();
  }

  #createPreviewButton(): HTMLButtonElement {
    if (typeof this.ui?.createPreviewButton === "function") {
      try {
        const btn = this.ui.createPreviewButton();
        btn.dataset.manabaExtPreviewKind = "key";
        return btn;
      } catch {
        // テンプレート未準備時はフォールバックボタン生成へ進む
      }
    }
    const btn = this.doc.createElement("button");
    btn.type = "button";
    btn.className = "manaba-ext-preview-btn";
    btn.dataset.manabaExtAction = "preview";
    btn.dataset.manabaExtPreviewKind = "key";
    btn.dataset.state = "loading";
    btn.textContent = getUiString(this.config, "keyPreviewLoadingLabel", "PDF準備中…");
    btn.title = getUiString(this.config, "keyPreviewLoadingTitle");
    return btn;
  }

  #syncPreviewButtonState(
    btn: HTMLButtonElement,
    sourceFilename: string,
    record: KeyConversionRecord,
  ): void {
    const pdfFilename = FilenameUtils.toPdfFilename(sourceFilename);
    if (record.ok && record.blobUrl) {
      btn.dataset.state = "ready";
      btn.textContent = getUiString(this.config, "keyPreviewReadyLabel", "PDF表示");
      const titleTpl = getUiString(this.config, "keyPreviewReadyTitle", "{filename}");
      btn.title = titleTpl.replaceAll("{filename}", pdfFilename);
    } else {
      console.warn("[manaba-ext] Key preload conversion failed:", sourceFilename, record.reason);
      btn.dataset.state = "error";
      btn.textContent = getUiString(this.config, "keyPreviewFailedLabel", "PDF変換不可");
      const failTpl = getUiString(this.config, "keyPreviewFailedTitle");
      btn.title = failTpl.replaceAll("{reason}", record.reason || "unknown");
    }
  }

  #openPdfPreviewWindow(url: string): Window | null {
    if (typeof this.previewManager?.openPreviewWindow === "function") {
      return this.previewManager.openPreviewWindow(url);
    }
    if (typeof this.openWindow === "function") {
      // PreviewManager が無い場合のフォールバックも新規タブで開く
      return this.openWindow(url, `manaba_ext_key_preview_${Date.now()}`);
    }
    return null;
  }

  #handlePreviewButtonClick(url: string, sourceFilename: string, btn: HTMLButtonElement): void {
    const resolved = this.resolvedCache.get(url);
    if (resolved?.ok && resolved.blobUrl) {
      this.#openPdfPreviewWindow(resolved.blobUrl);
      return;
    }

    // 失敗後にクリックされた場合は再変換を試行
    if (resolved && !resolved.ok) {
      this.conversionCache.delete(url);
      this.resolvedCache.delete(url);
      btn.dataset.state = "loading";
      btn.textContent = getUiString(this.config, "keyPreviewLoadingLabel", "PDF準備中…");
    }

    // ポップアップブロック回避のためユーザー操作内で同期的にウィンドウを確保
    const pendingWin = this.#openPdfPreviewWindow("about:blank");
    this.#getOrConvertKey(url, sourceFilename)
      .then((record) => {
        this.#syncPreviewButtonState(btn, sourceFilename, record);
        if (record.ok && record.blobUrl) {
          if (pendingWin?.location) {
            pendingWin.location.href = record.blobUrl;
          } else {
            this.#openPdfPreviewWindow(record.blobUrl);
          }
          return;
        }
        pendingWin?.close?.();
        this.ui?.showFormattedToast?.(
          getUiString(this.config, "keyConvertUnsupportedNotice"),
          { filename: sourceFilename },
          "warning",
        );
      })
      .catch(() => {
        pendingWin?.close?.();
      });
  }

  #enqueuePreload(url: string, sourceFilename: string): Promise<KeyConversionRecord> {
    const cached = this.conversionCache.get(url);
    if (cached) {
      return cached;
    }
    let resolvePromise: (record: KeyConversionRecord) => void = () => {};
    const entryPromise = new Promise<KeyConversionRecord>((resolve) => {
      resolvePromise = resolve;
    });
    this.conversionCache.set(url, entryPromise);

    this.preloadQueue = this.preloadQueue
      .then(async () => {
        const record = await this.#performFetchAndConvert(url, sourceFilename);
        this.resolvedCache.set(url, record);
        resolvePromise(record);
      })
      .catch((err) => {
        const failRecord: KeyConversionRecord = {
          ok: false,
          reason: err instanceof Error ? err.message : String(err),
        };
        this.resolvedCache.set(url, failRecord);
        resolvePromise(failRecord);
      });

    return entryPromise;
  }

  #getOrConvertKey(url: string, sourceFilename: string): Promise<KeyConversionRecord> {
    const cached = this.conversionCache.get(url);
    if (cached) {
      return cached;
    }
    const promise = this.#performFetchAndConvert(url, sourceFilename).then((record) => {
      this.resolvedCache.set(url, record);
      return record;
    });
    this.conversionCache.set(url, promise);
    return promise;
  }

  async #performFetchAndConvert(url: string, sourceFilename: string): Promise<KeyConversionRecord> {
    const fetched = await this.#fetchKeyBytes(url);
    if (!fetched.ok || !fetched.bytes) {
      return { ok: false, reason: fetched.reason };
    }
    const keyBytes = fetched.bytes;

    // Stage 1: ローカル ZIP 抽出 or 内蔵 .iwa レンダラを優先実行（外部送信なし）
    let result: {
      ok: boolean;
      source?: string;
      pdfBytes?: Uint8Array;
      reason?: string;
    } = await this.converter.convert(keyBytes, {
      filename: sourceFilename,
      converterEndpointUrl: "",
    });

    // Stage 2: 外部/ローカル変換エンドポイントが設定されていれば background 経由で高忠実度変換
    if (this.settings.converterEndpointUrl && result.source !== "embedded-preview") {
      const bgResult = await BrowserApi.sendMessage<BackgroundResponse>({
        type: "CONVERT_KEY_BYTES",
        filename: sourceFilename,
        bytesBase64: BrowserApi.bytesToBase64(keyBytes),
      }).catch(() => null);
      if (bgResult?.ok && bgResult.pdfBase64) {
        result = {
          ok: true,
          source: bgResult.source || "endpoint",
          pdfBytes: BrowserApi.base64ToBytes(bgResult.pdfBase64),
        };
      }
    }

    if (result.ok && result.pdfBytes) {
      const blobUrl =
        typeof URL?.createObjectURL === "function"
          ? URL.createObjectURL(
              new Blob([new Uint8Array(result.pdfBytes)], { type: "application/pdf" }),
            )
          : "";
      return {
        ok: true,
        pdfBytes: result.pdfBytes,
        blobUrl,
        source: result.source,
        pdfFilename: FilenameUtils.toPdfFilename(sourceFilename),
      };
    }

    return { ok: false, reason: result.reason };
  }

  async #fetchKeyBytes(url: string): Promise<{ ok: boolean; bytes?: Uint8Array; reason?: string }> {
    let fetchFailReason = "";
    try {
      if (typeof this.fetchImpl !== "function") {
        throw new Error("fetch_unavailable");
      }
      const response = await this.fetchImpl(url, { credentials: "include" });
      if (response?.ok) {
        const bytesMethod = (response as Response & { bytes?: () => Promise<Uint8Array> }).bytes;
        if (typeof bytesMethod === "function") {
          const direct = await bytesMethod.call(response).catch(() => null);
          if (direct && direct.length > 0) {
            return { ok: true, bytes: Uint8Array.from(direct) };
          }
        }
        const ab = await response.arrayBuffer().catch(() => null);
        if (ab) {
          const view = new Uint8Array(ab);
          if (view.length > 0) {
            return { ok: true, bytes: view };
          }
          if (typeof globalThis.structuredClone === "function") {
            try {
              const cloned = globalThis.structuredClone(ab);
              const clonedView = new Uint8Array(cloned);
              if (clonedView.length > 0) {
                return { ok: true, bytes: clonedView };
              }
            } catch {
              // fall through to background fetch
            }
          }
          fetchFailReason = `content_empty(byteLength=${ab.byteLength ?? "?"})`;
        } else {
          fetchFailReason = "content_null_arraybuffer";
        }
      } else {
        fetchFailReason = `content_http_${response?.status ?? "unknown"}`;
      }
    } catch (err) {
      fetchFailReason = `content_fetch_err:${err instanceof Error ? err.message : String(err)}`;
    }

    // Firefox Content Script 等で取得空振り・Xray 越境が生じた場合は background 側 fetch へフォールバック
    const bgRes = await BrowserApi.sendMessage<BackgroundResponse>({
      type: "FETCH_KEY_BYTES",
      url,
    }).catch((err) => ({
      ok: false,
      bytesBase64: undefined,
      reason: `bg_msg_err:${err instanceof Error ? err.message : String(err)}`,
    }));
    if (bgRes?.ok && bgRes.bytesBase64) {
      const bytes = BrowserApi.base64ToBytes(bgRes.bytesBase64);
      if (bytes.length > 0) {
        return { ok: true, bytes };
      }
    }

    return {
      ok: false,
      reason: `${fetchFailReason || "empty_fetch"}|${bgRes?.reason || "bg_unavailable"}`,
    };
  }

  /**
   * クリック対象リンクから .key ファイル名候補を抽出する
   */
  static detectKeyFilename(anchor: Element | null | undefined): string {
    if (!anchor) return "";
    const el = anchor as DomAnchorLike;
    const candidates = [
      el.getAttribute?.("download"),
      el.textContent?.trim(),
      FilenameUtils.extractFilenameFromUrl(el.href),
    ];
    for (const candidate of candidates) {
      if (candidate && FilenameUtils.isKeyFileNameOrUrl(candidate)) {
        return candidate.trim();
      }
    }
    return "";
  }

  #onDocumentClick(event: MouseEvent): void {
    if (!this.settings.alwaysConvertKeyToPdf) return;
    if (event.defaultPrevented || event.button !== 0) return;
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;

    const target = event.target as Element | null;
    const anchor = target?.closest?.("a[href]") as DomAnchorLike | null;
    if (!anchor || anchor.dataset?.manabaExtBypass === "true") return;

    const keyFilename = ManabaKeyDownloader.detectKeyFilename(anchor);
    if (!keyFilename) return;

    event.preventDefault();
    event.stopPropagation();

    this.downloadAndConvert(anchor.href || "", keyFilename).catch((err) => {
      this.ui.showFormattedToast(
        getUiString(this.config, "keyFallbackDownloadNotice"),
        { filename: keyFilename },
        "error",
      );
      console.error("[manaba-ext] Key download conversion error:", err);
    });
  }

  /**
   * .key を取得（または事前変換キャッシュを再利用）して PDF として保存する
   */
  async downloadAndConvert(url: string, sourceFilename: string): Promise<KeyDownloadResult> {
    const pdfFilename = FilenameUtils.toPdfFilename(sourceFilename);
    const baseHref = this.loc?.href || "https://cit.manaba.jp/ct/";
    let normalizedUrl = url;
    try {
      normalizedUrl = new URL(url, baseHref).href;
    } catch {
      // keep original url
    }

    if (!this.resolvedCache.get(normalizedUrl)?.ok) {
      this.ui.showFormattedToast(
        getUiString(this.config, "keyConvertingNotice"),
        { filename: sourceFilename },
        "info",
      );
    }

    // バックグラウンド側の重複インターセプトを抑制
    await BrowserApi.sendMessage({
      type: "MARK_BYPASS_DOWNLOAD",
      url,
    }).catch(() => {});

    const result = await this.#getOrConvertKey(normalizedUrl, sourceFilename);

    if (result.ok && result.pdfBytes) {
      const mode = this.#getDownloadOpenMode();
      const delivered = await this.#deliverConvertedPdf(result, pdfFilename, mode);
      const noticeTpl =
        result.source === "endpoint"
          ? getUiString(this.config, "keyConvertedEndpointNotice")
          : result.source === "iwork-renderer"
            ? getUiString(this.config, "keyConvertedIworkNotice") ||
              getUiString(this.config, "keyConvertedEmbeddedNotice")
            : getUiString(this.config, "keyConvertedEmbeddedNotice");
      this.ui.showFormattedToast(noticeTpl, { filename: pdfFilename }, "info");
      return {
        ok: true,
        filename: pdfFilename,
        source: result.source,
        mode: delivered.mode,
      };
    }

    this.ui.showFormattedToast(
      getUiString(this.config, "keyConvertUnsupportedNotice"),
      { filename: sourceFilename, reason: result.reason || "unknown" },
      "warning",
    );

    if (this.settings.keepOriginalKeyOnFail) {
      this.ui.showFormattedToast(
        getUiString(this.config, "keyFallbackDownloadNotice"),
        { filename: sourceFilename },
        "info",
      );
      await BrowserApi.sendMessage({
        type: "DOWNLOAD_ORIGINAL_KEY",
        url,
        filename: sourceFilename,
      });
    }

    return { ok: false, reason: result.reason };
  }

  #getDownloadOpenMode(): DownloadOpenMode {
    const raw = this.settings?.downloadOpenMode;
    return raw === "silent" || raw === "default" ? raw : "background-tab";
  }

  async #deliverConvertedPdf(
    result: KeyConversionRecord,
    pdfFilename: string,
    mode: DownloadOpenMode,
  ): Promise<{ mode: string }> {
    const pdfBytes = result.pdfBytes;
    if (!pdfBytes) {
      return { mode: "blob-fallback" };
    }

    if (mode === "background-tab") {
      const runtimeRoot = String(BrowserApi.getRuntimeUrl("") || "");
      const isFirefox = /^moz-extension:/i.test(runtimeRoot);
      if (!isFirefox && result.blobUrl) {
        const openRes = await this.sendMessage({
          type: "OPEN_BACKGROUND_TAB",
          url: result.blobUrl,
        }).catch(() => null);
        if (openRes?.ok) {
          return { mode: "background-tab" };
        }
      }

      const bgTabRes = await this.sendMessage({
        type: "OPEN_CONVERTED_PDF_TAB",
        filename: pdfFilename,
        blobUrl: result.blobUrl || undefined,
        pdfBase64: BrowserApi.bytesToBase64(pdfBytes),
      }).catch(() => null);
      if (bgTabRes?.ok) {
        return { mode: "background-tab" };
      }
    } else if (mode === "silent") {
      const dlRes = await this.sendMessage({
        type: "DOWNLOAD_CONVERTED_PDF",
        filename: pdfFilename,
        pdfBase64: BrowserApi.bytesToBase64(pdfBytes),
      }).catch(() => null);
      if (dlRes?.ok) {
        return { mode: "silent" };
      }
    }

    this.#triggerBlobDownload(pdfBytes, pdfFilename, "application/pdf");
    return { mode: mode === "default" ? "default" : "blob-fallback" };
  }

  #triggerBlobDownload(bytes: Uint8Array, filename: string, mimeType: string): void {
    const blob = new Blob([new Uint8Array(bytes)], { type: mimeType });
    const blobUrl = URL.createObjectURL(blob);
    const link = this.doc.createElement("a");
    link.href = blobUrl;
    link.download = filename;
    link.dataset.manabaExtBypass = "true";
    this.doc.body.appendChild(link);
    link.click();
    link.remove();
    globalThis.setTimeout(() => {
      URL.revokeObjectURL(blobUrl);
    }, 10_000);
  }
}
