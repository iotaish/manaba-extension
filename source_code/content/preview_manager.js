// content/preview_manager.js — manaba の資料プレビューを複数ウィンドウで同時に開けるようにする制御

(() => {
  const root = globalThis.ManabaExt ?? (globalThis.ManabaExt = {});

  const DEFAULT_WINDOW_FEATURES =
    "toolbar=no,location=no,directories=no,status=no,menubar=no,scrollbars=yes,resizable=yes,width=1042,height=800";

  /**
   * manaba 標準の単一ポップアップ（windowName = null）を固有ウィンドウ名で開くよう補完するクラス
   */
  class ManabaPreviewManager {
    /**
     * @param {object} config
     * @param {{
     *   documentRef?: Document,
     *   locationRef?: Location,
     *   openWindow?: typeof window.open,
     *   windowFeatures?: string
     * }} [options]
     */
    constructor(config, options = {}) {
      this.config = config;
      this.ui = options.uiManager || null;
      this.doc = options.documentRef || globalThis.document;
      this.loc = options.locationRef || globalThis.location;
      this.openWindow = options.openWindow || globalThis.open?.bind(globalThis);
      this.windowFeatures = options.windowFeatures || DEFAULT_WINDOW_FEATURES;
      this.enabled = true;
      this.previewOpenMode = "tab";
      this.pdfPreviewEnabled = true;
      this.windowSeq = 0;
      this.observer = null;
      this.scanTimer = null;
      this.domReadyBound = false;
      this.boundClickHandler = (event) => this.#onDocumentClick(event);
      this.boundDomReadyHandler = () => {
        if (this.pdfPreviewEnabled) {
          this.injectPdfPreviewButtons();
          this.#startObserver();
        }
      };
    }

    init(settings = {}) {
      this.enabled = Boolean(settings.multiPreviewEnabled ?? true);
      this.previewOpenMode = ManabaPreviewManager.normalizePreviewOpenMode(
        settings.previewOpenMode,
      );
      this.pdfPreviewEnabled = Boolean(settings.pdfPreviewEnabled ?? true);
      this.doc?.addEventListener?.("click", this.boundClickHandler, true);
      if (this.pdfPreviewEnabled) {
        if (
          this.doc?.readyState === "loading" &&
          typeof this.doc.addEventListener === "function"
        ) {
          if (!this.domReadyBound) {
            this.domReadyBound = true;
            this.doc.addEventListener("DOMContentLoaded", this.boundDomReadyHandler, {
              once: true,
            });
          }
        } else {
          this.injectPdfPreviewButtons();
          this.#startObserver();
        }
      }
    }

    updateSettings(settings = {}) {
      const prevPdfEnabled = this.pdfPreviewEnabled;
      this.enabled = Boolean(settings.multiPreviewEnabled ?? true);
      this.previewOpenMode = ManabaPreviewManager.normalizePreviewOpenMode(
        settings.previewOpenMode,
      );
      this.pdfPreviewEnabled = Boolean(settings.pdfPreviewEnabled ?? true);
      if (!this.pdfPreviewEnabled) {
        this.#stopObserver();
        this.removeInjectedPdfPreviewButtons();
      } else if (!prevPdfEnabled) {
        this.injectPdfPreviewButtons();
        this.#startObserver();
      }
    }

    destroy() {
      this.#stopObserver();
      this.doc?.removeEventListener?.("click", this.boundClickHandler, true);
      this.doc?.removeEventListener?.("DOMContentLoaded", this.boundDomReadyHandler);
      this.domReadyBound = false;
      this.removeInjectedPdfPreviewButtons();
    }

    #startObserver() {
      const target = this.doc?.body || this.doc?.documentElement;
      if (this.observer || typeof MutationObserver !== "function" || !target) return;
      this.observer = new MutationObserver((mutations) => {
        if (!this.pdfPreviewEnabled) return;
        const hasExternal = mutations.some((m) =>
          ManabaPreviewManager.#hasExternalNodes(m.addedNodes)
        );
        if (!hasExternal) return;
        if (this.scanTimer !== null) return;
        this.scanTimer = globalThis.setTimeout(() => {
          this.scanTimer = null;
          if (this.pdfPreviewEnabled) {
            this.injectPdfPreviewButtons();
          }
        }, 150);
      });
      this.observer.observe(target, { childList: true, subtree: true });
    }

    #stopObserver() {
      if (this.scanTimer !== null) {
        globalThis.clearTimeout(this.scanTimer);
        this.scanTimer = null;
      }
      this.observer?.disconnect();
      this.observer = null;
    }

    static #hasExternalNodes(nodeList) {
      if (!nodeList || nodeList.length === 0) return false;
      for (const node of nodeList) {
        if (node?.nodeType !== 1) continue;
        if (!node.dataset?.manabaExtAction && !node.dataset?.manabaExtDialog) {
          return true;
        }
      }
      return false;
    }

    removeInjectedPdfPreviewButtons() {
      this.doc?.querySelectorAll?.(
        '[data-manaba-ext-action="preview"][data-manaba-ext-preview-kind="pdf"]',
      ).forEach((el) => el.remove());
      this.doc?.querySelectorAll?.("[data-manaba-ext-pdf-preview-bound]").forEach((el) => {
        delete el.dataset.manabaExtPdfPreviewBound;
      });
    }

    /**
     * プレビューボタンが無いコースニュース等の PDF 添付リンク横に「PDF表示」ボタンを注入する
     */
    injectPdfPreviewButtons() {
      if (!this.pdfPreviewEnabled || typeof this.doc?.querySelectorAll !== "function") {
        return;
      }

      const anchors = this.doc.querySelectorAll("a[href]");
      const baseHref = this.loc?.href || "https://cit.manaba.jp/ct/";
      const byUrl = new Map();

      for (const anchor of anchors) {
        const resolved = ManabaPreviewManager.resolvePdfAttachment(anchor, baseHref);
        if (!resolved) continue;

        const existing = byUrl.get(resolved.normalizedUrl);
        const hasText = Boolean(String(anchor.textContent || "").trim());
        if (!existing || (!existing.hasText && hasText)) {
          byUrl.set(resolved.normalizedUrl, { anchor, hasText, ...resolved });
        }
      }

      for (const entry of byUrl.values()) {
        const { anchor, previewUrl, filename } = entry;
        if (anchor.dataset?.manabaExtPdfPreviewBound === "true") continue;
        if (ManabaPreviewManager.hasExistingPreviewControl(anchor, baseHref)) continue;

        if (anchor.dataset) anchor.dataset.manabaExtPdfPreviewBound = "true";

        const previewBtn = this.#createPdfPreviewButton(filename);
        previewBtn.addEventListener("click", (event) => {
          event?.preventDefault?.();
          event?.stopPropagation?.();
          this.openPreviewWindow(previewUrl);
        });

        const inlineContainer = anchor.closest?.(".inlineattachment");
        const descBox = anchor.closest?.(".file")
          ? inlineContainer?.querySelector?.(".inlineaf-description")
          : null;
        if (descBox && typeof descBox.appendChild === "function") {
          descBox.appendChild(previewBtn);
        } else if (typeof anchor.insertAdjacentElement === "function") {
          anchor.insertAdjacentElement("afterend", previewBtn);
        }
      }

      this.observer?.takeRecords?.();
    }

    #createPdfPreviewButton(filename) {
      const label = this.config?.ui?.pdfPreviewLabel || "PDF表示";
      const titleTpl = this.config?.ui?.pdfPreviewTitle ||
        "{filename} をプレビュー表示（クリックで新しいタブまたはウィンドウを開きます）";
      const title = titleTpl.replaceAll("{filename}", filename);

      const btn = typeof this.ui?.createPreviewButton === "function"
        ? this.ui.createPreviewButton(label, title)
        : this.doc.createElement("button");

      btn.type = "button";
      btn.className = "manaba-ext-preview-btn";
      btn.dataset.manabaExtAction = "preview";
      btn.dataset.manabaExtPreviewKind = "pdf";
      btn.dataset.state = "ready";
      btn.textContent = label;
      btn.title = title;
      return btn;
    }

    /**
     * manaba 内のプレビュー可能な PDF 添付リンクかどうか判定し、プレビュー URL 等を返す
     * @param {Element | null} anchor
     * @param {string} pageUrl
     * @returns {{ normalizedUrl: string, previewUrl: string, filename: string } | null}
     */
    static resolvePdfAttachment(anchor, pageUrl) {
      if (
        !anchor || anchor.dataset?.manabaExtBypass === "true" || anchor.dataset?.manabaExtAction
      ) {
        return null;
      }

      const rawHref = String(anchor.getAttribute?.("href") || anchor.href || "").trim();
      if (
        !rawHref || rawHref.startsWith("#") || /^(?:javascript|mailto|blob|data):/i.test(rawHref)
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

      const inlineAttachment = anchor.closest?.(".inlineattachment");
      const inInlineAttachment = Boolean(inlineAttachment);
      const inInlinePdfAttachment = Boolean(anchor.closest?.(".inlineattachment.cst-pdf"));
      const inNewsOrAttachmentArea = Boolean(
        anchor.closest?.(".msg-text, .msg-body, .groupnews-msg, .attachments, .pageattachments"),
      );
      const isNewsPage = /_news(?:list)?(?:_|$)/i.test(parsedPage.pathname);

      if (!inInlineAttachment && !inNewsOrAttachmentArea && !isNewsPage) {
        return null;
      }
      if (!inInlineAttachment && anchor.closest?.("table.stdlist-report, .report-form")) {
        return null;
      }

      const hasPdfExtension = (val) => {
        if (root.FilenameUtils?.isPdfFileNameOrUrl) {
          return root.FilenameUtils.isPdfFileNameOrUrl(val);
        }
        const clean = String(val || "").trim().split(/[?#]/)[0];
        return /\.pdf$/i.test(clean);
      };

      const pathname = parsedUrl.pathname || "";
      const pathExtMatch = pathname.match(/\.([a-z0-9]{1,10})$/i);
      if (pathExtMatch && pathExtMatch[1].toLowerCase() !== "pdf") {
        return null;
      }

      const isPdfByUrl = hasPdfExtension(pathname);
      const downloadAttr = String(anchor.getAttribute?.("download") || "").trim();
      const linkText = String(anchor.textContent || "").trim();
      const isPdfByDownload = hasPdfExtension(downloadAttr);
      const isPdfByText = hasPdfExtension(linkText);

      if (!inInlinePdfAttachment && !isPdfByUrl && !isPdfByDownload && !isPdfByText) {
        return null;
      }

      // コースニュース等では ?view=full または manaba 添付パス (例: /ct/..._<id>/...pdf) が使われる
      const isManabaAttachmentUrl = inInlineAttachment ||
        parsedUrl.searchParams.get("view") === "full" ||
        /\/ct\/[^/]+_\d+\//i.test(pathname);
      if (!isManabaAttachmentUrl) {
        return null;
      }

      const previewUrlObj = new URL(parsedUrl.href);
      previewUrlObj.searchParams.set("view", "browserpreview");

      const urlFilename = root.FilenameUtils?.extractFilenameFromUrl?.(parsedUrl.href) ||
        (() => {
          try {
            return decodeURIComponent(pathname.split("/").filter(Boolean).pop() || "");
          } catch {
            return pathname.split("/").filter(Boolean).pop() || "";
          }
        })();

      return {
        normalizedUrl: parsedUrl.href,
        previewUrl: previewUrlObj.href,
        filename: downloadAttr || urlFilename || "document.pdf",
      };
    }

    /**
     * 同一添付ブロック内に manaba 標準または拡張機能注入済みのプレビューコントロールがあるか確認する
     * @param {Element | null} anchor
     * @param {string} pageUrl
     * @returns {boolean}
     */
    static hasExistingPreviewControl(anchor, pageUrl) {
      const container = anchor?.closest?.(".inlineattachment, .inlineaf-description") ||
        anchor?.closest?.("li, td, dd, p");
      if (!container || typeof container.querySelectorAll !== "function") {
        return false;
      }

      if (container.querySelector?.('[data-manaba-ext-action="preview"]')) {
        return true;
      }

      const controls = container.querySelectorAll(
        'input[type="image"], button, a[href], input[type="button"]',
      );
      for (const ctrl of controls) {
        if (ManabaPreviewManager.resolvePreviewUrl(ctrl, pageUrl)) {
          return true;
        }
      }
      return false;
    }

    /**
     * previewOpenMode の値が "tab" | "popup" 以外の場合は "tab" に正規化する
     * @param {string | null | undefined} value
     * @returns {"tab" | "popup"}
     */
    static normalizePreviewOpenMode(value) {
      return value === "popup" ? "popup" : "tab";
    }

    /**
     * プレビュー URL を開く
     * - "tab" モード: _blank のみで新規タブを開く（複数同時表示 ON のときは固有ウィンドウ名で毎回新しいタブ、
     *   OFF のときは固有名で同一タブを再利用）
     * - "popup" モード: 従来どおり width/height 指定のポップアップウィンドウで開く
     * @param {string} url
     * @returns {Window | null}
     */
    openPreviewWindow(url) {
      if (typeof this.openWindow !== "function") return null;
      const targetName = this.enabled
        ? `manaba_ext_preview_${++this.windowSeq}`
        : "manaba_ext_preview_single";
      if (this.previewOpenMode === "tab") {
        return this.openWindow(url, targetName);
      }
      return this.openWindow(url, targetName, this.windowFeatures);
    }

    /**
     * クリックされた要素から manaba プレビューボタンの遷移先 URL を解決する
     * @param {Element | null} target
     * @param {string} pageUrl
     * @returns {string}
     */
    static resolvePreviewUrl(target, pageUrl) {
      const control = target?.closest?.(
        'input[type="image"], button, a[href], input[type="button"]',
      );
      if (!control || control.dataset?.manabaExtAction) {
        return "";
      }

      const onclickAttr = String(control.getAttribute?.("onclick") || "").trim();
      if (!onclickAttr) return "";

      // 1. report_* 等で使われる openpreviewwindow(rptdataid, browserpreview)
      const reportMatch = onclickAttr.match(
        /openpreviewwindow\s*\(\s*['"]?(\d+)['"]?\s*(?:,\s*(true|false))?\s*\)/i,
      );
      if (reportMatch) {
        const rptdataid = reportMatch[1];
        const isBrowser = reportMatch[2] ? reportMatch[2].toLowerCase() === "true" : true;
        const view = isBrowser ? "browserpreview" : "htmlpreview";
        const parsedPage = new URL(pageUrl || "https://cit.manaba.jp/ct/");
        const basePath = parsedPage.pathname.replace(/\/$/, "");
        return new URL(`${basePath}_${rptdataid}?view=${view}`, parsedPage.origin).href;
      }

      // 2. page_* 等の inlineattachment で使われる window.open(this.title, null, ...)
      if (/window\.open\s*\(\s*this\.title\b/i.test(onclickAttr)) {
        const titleUrl = String(control.getAttribute?.("title") || control.title || "").trim();
        if (titleUrl && /\?view=(?:browser|html)preview/i.test(titleUrl)) {
          return new URL(titleUrl, pageUrl).href;
        }
      }

      // 3. リテラル URL を渡す window.open('...?view=browserpreview', null, ...)
      const literalMatch = onclickAttr.match(
        /window\.open\s*\(\s*(['"])([^'"]+\?view=(?:browser|html)preview[^'"]*)\1/i,
      );
      if (literalMatch?.[2]) {
        return new URL(literalMatch[2], pageUrl).href;
      }

      return "";
    }

    #onDocumentClick(event) {
      // 複数同時表示が OFF でも "tab" モードでは manaba 標準のポップアップを開き直すため横取りする
      if (!this.enabled && this.previewOpenMode !== "tab") return;
      if (event.defaultPrevented || event.button !== 0) return;
      if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;

      const pageUrl = this.loc?.href || "https://cit.manaba.jp/ct/";
      const previewUrl = ManabaPreviewManager.resolvePreviewUrl(event.target, pageUrl);
      if (!previewUrl) return;

      event.preventDefault();
      event.stopPropagation?.();
      event.stopImmediatePropagation?.();
      this.openPreviewWindow(previewUrl);
    }
  }

  root.ManabaPreviewManager = ManabaPreviewManager;
})();
