// content/download_manager.ts — manaba の添付ファイルダウンロード時のタブ・フォーカス制御

import { BrowserApi } from "../shared/browser_api.ts";
import { FilenameUtils } from "../shared/filename_utils.ts";
import type { DownloadOpenMode, ExtensionConfig, UserSettings } from "../types/config.ts";
import type { BackgroundRequestMessage, BackgroundResponse } from "../types/messages.ts";
import { ManabaKeyDownloader } from "./key_downloader.ts";
import type { ToastTone } from "./ui_manager.ts";

const VALID_DOWNLOAD_MODES = new Set<string>(["background-tab", "silent", "default"]);
const NON_DOWNLOAD_EXT_RE = /\.(?:html?|xhtml|php|cgi|asp|aspx|jsp)$/i;
const FILE_EXT_RE = /\.[a-z0-9]{1,10}$/i;
const ATTACHMENT_SEGMENT_RE = /\/ct\/[^/]+_\d+\/[^/]+$/i;
const REPORT_FILE_PATH_RE = /\/ct\/[^/]+_report_\d+_\d+(?:\/|$)/i;
const MANABA_PAGE_PATH_RE =
  /^\/ct\/(?:home(?:_(?:course)?(?:_(?:past|upcoming|all)?(?:_y\d+)?)?)?|login|logout|course_\d+(?:_(?:news|topics|report|query|survey|page)(?:_\d+)?)?|page_[a-z0-9]+)$/i;
const PREVIEW_ONCLICK_RE =
  /openpreviewwindow\s*\(|window\.open\s*\([^)]*\?view=(?:browser|html)preview/i;
const REPORT_CONTAINER_SELECTOR =
  "table.stdlist-report, .report-form, .report-formV2, .report-file, .attachments, .pageattachments";

export interface DownloadManagerUiLike {
  showFormattedToast?: (
    templateText: string | undefined,
    vars?: Record<string, string | number>,
    tone?: ToastTone,
  ) => void;
}

export interface ManabaDownloadManagerOptions {
  uiManager?: DownloadManagerUiLike | null;
  documentRef?: Document;
  locationRef?: Location;
  sendMessage?: (msg: BackgroundRequestMessage) => Promise<BackgroundResponse>;
  openWindow?: typeof globalThis.open;
}

export interface DownloadTarget {
  url: string;
  displayName: string;
  requestedFilename: string;
}

export interface ResolveDownloadTargetOptions {
  skipKeyFiles?: boolean;
}

interface DomAnchorLike extends Element {
  href?: string;
  dataset?: DOMStringMap;
}

function getUiString(config: ExtensionConfig | undefined, key: string): string | undefined {
  const value = config?.ui?.[key];
  return typeof value === "string" ? value : undefined;
}

/**
 * manaba 上の添付ファイルリンククリック時の挙動（背面タブ / 直接保存 / 標準）を制御するクラス
 */
export class ManabaDownloadManager {
  config: ExtensionConfig;
  ui: DownloadManagerUiLike | null;
  doc: Document;
  loc: Location;
  sendMessage: (msg: BackgroundRequestMessage) => Promise<BackgroundResponse>;
  openWindow: typeof globalThis.open | undefined;
  downloadOpenMode: DownloadOpenMode;
  alwaysConvertKeyToPdf: boolean;
  boundClickHandler: (event: MouseEvent) => void;

  constructor(config: ExtensionConfig, options: ManabaDownloadManagerOptions = {}) {
    this.config = config;
    this.ui = options.uiManager || null;
    this.doc = options.documentRef || globalThis.document;
    this.loc = options.locationRef || globalThis.location;
    this.sendMessage =
      options.sendMessage || ((msg) => BrowserApi.sendMessage<BackgroundResponse>(msg));
    this.openWindow = options.openWindow || globalThis.open?.bind(globalThis);
    this.downloadOpenMode = "background-tab";
    this.alwaysConvertKeyToPdf = true;
    this.boundClickHandler = (event) => this.#onDocumentClick(event);
  }

  /**
   * downloadOpenMode の値を "background-tab" | "silent" | "default" に正規化する
   */
  static normalizeDownloadOpenMode(value: string | null | undefined): DownloadOpenMode {
    return typeof value === "string" && VALID_DOWNLOAD_MODES.has(value)
      ? (value as DownloadOpenMode)
      : "background-tab";
  }

  init(settings: Partial<UserSettings> = {}): void {
    this.downloadOpenMode = ManabaDownloadManager.normalizeDownloadOpenMode(
      settings.downloadOpenMode,
    );
    this.alwaysConvertKeyToPdf = Boolean(settings.alwaysConvertKeyToPdf ?? true);
    this.doc?.addEventListener?.("click", this.boundClickHandler, true);
  }

  updateSettings(settings: Partial<UserSettings> = {}): void {
    this.downloadOpenMode = ManabaDownloadManager.normalizeDownloadOpenMode(
      settings.downloadOpenMode,
    );
    this.alwaysConvertKeyToPdf = Boolean(settings.alwaysConvertKeyToPdf ?? true);
  }

  destroy(): void {
    this.doc?.removeEventListener?.("click", this.boundClickHandler, true);
  }

  /**
   * リンクが制御対象の添付ファイルダウンロードかどうかを判定し、対象情報を返す
   */
  static resolveDownloadTarget(
    anchor: Element | null | undefined,
    pageUrl: string,
    options: ResolveDownloadTargetOptions = {},
  ): DownloadTarget | null {
    const el = anchor as DomAnchorLike | null | undefined;
    if (!el || el.dataset?.manabaExtBypass === "true" || el.dataset?.manabaExtAction) {
      return null;
    }

    const rawHref = String(el.getAttribute?.("href") || el.href || "").trim();
    if (
      !rawHref ||
      rawHref.startsWith("#") ||
      /^(?:javascript|mailto|tel|blob|data):/i.test(rawHref)
    ) {
      return null;
    }

    const baseHref = pageUrl || "https://cit.manaba.jp/ct/";
    let parsedUrl: URL;
    let parsedPage: URL;
    try {
      parsedUrl = new URL(rawHref, baseHref);
      parsedPage = new URL(baseHref);
    } catch {
      return null;
    }

    if (!/^https?:$/i.test(parsedUrl.protocol)) return null;
    if (parsedUrl.origin !== parsedPage.origin) return null;

    // プレビュー URL・プレビュー起動コントロールは対象外
    const viewParam = (parsedUrl.searchParams.get("view") || "").toLowerCase();
    if (viewParam === "browserpreview" || viewParam === "htmlpreview") {
      return null;
    }
    const onclickAttr = String(el.getAttribute?.("onclick") || "").trim();
    if (onclickAttr && PREVIEW_ONCLICK_RE.test(onclickAttr)) {
      return null;
    }

    // .key 自動 PDF 変換が有効な場合は key_downloader.ts に委ねる
    if (options.skipKeyFiles && ManabaDownloadManager.#isKeyAnchor(el)) {
      return null;
    }

    const pathname = parsedUrl.pathname || "";
    const hasDownloadAttr = Boolean(el.hasAttribute?.("download"));
    const isFullView = viewParam === "full";
    const inInlineAttachment = Boolean(el.closest?.(".inlineattachment"));
    const lastSegment = pathname.split("/").filter(Boolean).pop() || "";
    const isAttachmentPath =
      ATTACHMENT_SEGMENT_RE.test(pathname) &&
      FILE_EXT_RE.test(lastSegment) &&
      !NON_DOWNLOAD_EXT_RE.test(lastSegment);
    const isReportFilePath =
      REPORT_FILE_PATH_RE.test(pathname) &&
      !parsedUrl.searchParams.has("action") &&
      Boolean(el.closest?.(REPORT_CONTAINER_SELECTOR));

    // 明示的な ?view=full / download 属性が無い通常の画面遷移リンクを誤捕捉しない
    if (!isFullView && !hasDownloadAttr && MANABA_PAGE_PATH_RE.test(pathname)) {
      return null;
    }
    if (
      !isFullView &&
      !hasDownloadAttr &&
      !inInlineAttachment &&
      !isAttachmentPath &&
      !isReportFilePath
    ) {
      return null;
    }

    const requestedFilename = String(el.getAttribute?.("download") || "").trim();
    const extractedName = FilenameUtils.extractFilenameFromUrl(parsedUrl.href);
    const linkText = String(el.textContent || "").trim();
    const displayName =
      requestedFilename ||
      (FILE_EXT_RE.test(extractedName) ? extractedName : "") ||
      linkText ||
      extractedName ||
      "file";

    return {
      url: parsedUrl.href,
      displayName,
      requestedFilename,
    };
  }

  static #isKeyAnchor(anchor: DomAnchorLike): boolean {
    return Boolean(ManabaKeyDownloader.detectKeyFilename(anchor));
  }

  #onDocumentClick(event: MouseEvent): void {
    if (this.downloadOpenMode === "default") return;
    if (event.defaultPrevented || event.button !== 0) return;
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;

    const targetEl = event.target as Element | null;
    const anchor = targetEl?.closest?.("a[href]") as DomAnchorLike | null;
    if (!anchor) return;

    const pageUrl = this.loc?.href || "https://cit.manaba.jp/ct/";
    const target = ManabaDownloadManager.resolveDownloadTarget(anchor, pageUrl, {
      skipKeyFiles: this.alwaysConvertKeyToPdf,
    });
    if (!target) return;

    event.preventDefault();
    event.stopPropagation?.();

    if (this.downloadOpenMode === "background-tab") {
      void this.openInBackgroundTab(target);
      return;
    }
    void this.downloadInBackground(target);
  }

  /**
   * background の tabs API を経由してフォーカスを移さず別タブで開く
   */
  async openInBackgroundTab(target: DownloadTarget): Promise<BackgroundResponse> {
    try {
      const res = await this.sendMessage({
        type: "OPEN_BACKGROUND_TAB",
        url: target.url,
      });
      if (res?.ok) {
        return res;
      }
      this.ui?.showFormattedToast?.(
        getUiString(this.config, "silentDownloadErrorNotice"),
        { filename: target.displayName },
        "error",
      );
      return res || { ok: false, reason: "unknown" };
    } catch (err) {
      console.warn("[manaba-ext] Background tab open failed, falling back to window.open:", err);
      this.openWindow?.(target.url, "_blank", "noopener");
      return {
        ok: false,
        fallback: true,
        reason: err instanceof Error ? err.message : String(err),
      };
    }
  }

  /**
   * background の downloads API を経由してタブを開かずにファイルを保存する
   */
  async downloadInBackground(target: DownloadTarget): Promise<BackgroundResponse> {
    try {
      const res = await this.sendMessage({
        type: "DOWNLOAD_FILE",
        url: target.url,
        filename: target.requestedFilename || undefined,
      });
      if (res?.ok) {
        return res;
      }
      if (res?.reason === "html_response") {
        this.ui?.showFormattedToast?.(
          getUiString(this.config, "silentDownloadHtmlNotice"),
          { filename: target.displayName },
          "warning",
        );
        return res;
      }
      this.ui?.showFormattedToast?.(
        getUiString(this.config, "silentDownloadErrorNotice"),
        { filename: target.displayName },
        "error",
      );
      return res || { ok: false, reason: "unknown" };
    } catch (err) {
      console.warn("[manaba-ext] Background download failed, falling back to <a download>:", err);
      this.#triggerAnchorDownload(target.url, target.requestedFilename);
      return {
        ok: false,
        fallback: true,
        reason: err instanceof Error ? err.message : String(err),
      };
    }
  }

  #triggerAnchorDownload(url: string, filename: string): void {
    if (!this.doc?.createElement || !this.doc?.body) return;
    const link = this.doc.createElement("a");
    link.href = url;
    link.download = filename || "";
    link.dataset.manabaExtBypass = "true";
    this.doc.body.appendChild(link);
    link.click();
    link.remove();
  }
}
