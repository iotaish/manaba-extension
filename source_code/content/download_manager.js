// content/download_manager.js — manaba の添付ファイルダウンロード時のタブ・フォーカス制御

(() => {
  const root = globalThis.ManabaExt ?? (globalThis.ManabaExt = {});

  const VALID_DOWNLOAD_MODES = new Set(["background-tab", "silent", "default"]);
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

  /**
   * manaba 上の添付ファイルリンククリック時の挙動（背面タブ / 直接保存 / 標準）を制御するクラス
   */
  class ManabaDownloadManager {
    /**
     * @param {object} config
     * @param {{
     *   uiManager?: object,
     *   documentRef?: Document,
     *   locationRef?: Location,
     *   sendMessage?: (msg: object) => Promise<object>,
     *   openWindow?: typeof window.open
     * }} [options]
     */
    constructor(config, options = {}) {
      this.config = config;
      this.ui = options.uiManager || null;
      this.doc = options.documentRef || globalThis.document;
      this.loc = options.locationRef || globalThis.location;
      this.sendMessage = options.sendMessage ||
        ((msg) => root.BrowserApi.sendMessage(msg));
      this.openWindow = options.openWindow || globalThis.open?.bind(globalThis);
      this.downloadOpenMode = "background-tab";
      this.alwaysConvertKeyToPdf = true;
      this.boundClickHandler = (event) => this.#onDocumentClick(event);
    }

    /**
     * downloadOpenMode の値を "background-tab" | "silent" | "default" に正規化する
     * @param {string | null | undefined} value
     * @returns {"background-tab" | "silent" | "default"}
     */
    static normalizeDownloadOpenMode(value) {
      return VALID_DOWNLOAD_MODES.has(value) ? value : "background-tab";
    }

    init(settings = {}) {
      this.downloadOpenMode = ManabaDownloadManager.normalizeDownloadOpenMode(
        settings.downloadOpenMode,
      );
      this.alwaysConvertKeyToPdf = Boolean(settings.alwaysConvertKeyToPdf ?? true);
      this.doc?.addEventListener?.("click", this.boundClickHandler, true);
    }

    updateSettings(settings = {}) {
      this.downloadOpenMode = ManabaDownloadManager.normalizeDownloadOpenMode(
        settings.downloadOpenMode,
      );
      this.alwaysConvertKeyToPdf = Boolean(settings.alwaysConvertKeyToPdf ?? true);
    }

    destroy() {
      this.doc?.removeEventListener?.("click", this.boundClickHandler, true);
    }

    /**
     * リンクが制御対象の添付ファイルダウンロードかどうかを判定し、対象情報を返す
     * @param {Element | null} anchor
     * @param {string} pageUrl
     * @param {{ skipKeyFiles?: boolean }} [options]
     * @returns {{ url: string, displayName: string, requestedFilename: string } | null}
     */
    static resolveDownloadTarget(anchor, pageUrl, options = {}) {
      if (
        !anchor ||
        anchor.dataset?.manabaExtBypass === "true" ||
        anchor.dataset?.manabaExtAction
      ) {
        return null;
      }

      const rawHref = String(anchor.getAttribute?.("href") || anchor.href || "").trim();
      if (
        !rawHref ||
        rawHref.startsWith("#") ||
        /^(?:javascript|mailto|tel|blob|data):/i.test(rawHref)
      ) {
        return null;
      }

      const baseHref = pageUrl || "https://cit.manaba.jp/ct/";
      let parsedUrl;
      let parsedPage;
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
      const onclickAttr = String(anchor.getAttribute?.("onclick") || "").trim();
      if (onclickAttr && PREVIEW_ONCLICK_RE.test(onclickAttr)) {
        return null;
      }

      // .key 自動 PDF 変換が有効な場合は key_downloader.js に委ねる
      if (options.skipKeyFiles && ManabaDownloadManager.#isKeyAnchor(anchor, parsedUrl)) {
        return null;
      }

      const pathname = parsedUrl.pathname || "";
      const hasDownloadAttr = Boolean(anchor.hasAttribute?.("download"));
      const isFullView = viewParam === "full";
      const inInlineAttachment = Boolean(anchor.closest?.(".inlineattachment"));
      const lastSegment = pathname.split("/").filter(Boolean).pop() || "";
      const isAttachmentPath = ATTACHMENT_SEGMENT_RE.test(pathname) &&
        FILE_EXT_RE.test(lastSegment) &&
        !NON_DOWNLOAD_EXT_RE.test(lastSegment);
      const isReportFilePath = REPORT_FILE_PATH_RE.test(pathname) &&
        !parsedUrl.searchParams.has("action") &&
        Boolean(anchor.closest?.(REPORT_CONTAINER_SELECTOR));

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

      const requestedFilename = String(anchor.getAttribute?.("download") || "").trim();
      const extractedName = root.FilenameUtils?.extractFilenameFromUrl?.(parsedUrl.href) ||
        (() => {
          try {
            return decodeURIComponent(lastSegment);
          } catch {
            return lastSegment;
          }
        })();
      const linkText = String(anchor.textContent || "").trim();
      const displayName = requestedFilename ||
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

    static #isKeyAnchor(anchor, parsedUrl) {
      if (root.ManabaKeyDownloader?.detectKeyFilename) {
        return Boolean(root.ManabaKeyDownloader.detectKeyFilename(anchor));
      }
      const isKey = root.FilenameUtils?.isKeyFileNameOrUrl;
      if (typeof isKey !== "function") return false;
      return Boolean(
        isKey(anchor.getAttribute?.("download")) ||
          isKey(anchor.textContent) ||
          isKey(parsedUrl?.pathname),
      );
    }

    #onDocumentClick(event) {
      if (this.downloadOpenMode === "default") return;
      if (event.defaultPrevented || event.button !== 0) return;
      if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;

      const anchor = event.target?.closest?.("a[href]");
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
     * @param {{ url: string, displayName: string, requestedFilename: string }} target
     * @returns {Promise<object>}
     */
    async openInBackgroundTab(target) {
      try {
        const res = await this.sendMessage({
          type: "OPEN_BACKGROUND_TAB",
          url: target.url,
        });
        if (res?.ok) {
          return res;
        }
        this.ui?.showFormattedToast?.(
          this.config?.ui?.silentDownloadErrorNotice,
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
     * @param {{ url: string, displayName: string, requestedFilename: string }} target
     * @returns {Promise<object>}
     */
    async downloadInBackground(target) {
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
            this.config?.ui?.silentDownloadHtmlNotice,
            { filename: target.displayName },
            "warning",
          );
          return res;
        }
        this.ui?.showFormattedToast?.(
          this.config?.ui?.silentDownloadErrorNotice,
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

    #triggerAnchorDownload(url, filename) {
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

  root.ManabaDownloadManager = ManabaDownloadManager;
})();
