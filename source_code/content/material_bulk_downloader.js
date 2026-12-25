// content/material_bulk_downloader.js — 講義資料の一括 ZIP 保存（個別ページ／コンテンツ一覧ページ）

(() => {
  const root = globalThis.ManabaExt ?? (globalThis.ManabaExt = {});

  const ATTACHMENT_SELECTOR =
    ".inlineattachment a[href], .inlineaf-description a[href], .iadroppedfiles a[href], .attachments a[href], .pageattachments a[href]";
  const PAGE_LINK_SELECTOR = "table.contentslist td.about-contents a[href^='page_']";

  /**
   * 個別コンテンツページ／一覧ページの添付資料を順次取得して ZIP にまとめるクラス
   */
  class ManabaMaterialBulkDownloader {
    static ATTACHMENT_SELECTOR = ATTACHMENT_SELECTOR;
    static PAGE_LINK_SELECTOR = PAGE_LINK_SELECTOR;

    /**
     * @param {object} config
     * @param {object | null} uiManager
     * @param {{
     *   documentRef?: Document,
     *   locationRef?: Location,
     *   fetchImpl?: typeof fetch,
     *   converter?: {convert: (bytes: Uint8Array, options?: object) => Promise<object>},
     *   sendMessage?: (message: object) => Promise<object>,
     *   requestDelayMs?: number
     * }} [options]
     */
    constructor(config, uiManager, options = {}) {
      this.config = config;
      this.ui = uiManager || null;
      this.doc = options.documentRef || globalThis.document;
      this.loc = options.locationRef || globalThis.location;
      this.fetchImpl = options.fetchImpl || globalThis.fetch?.bind(globalThis);
      this.converter = "converter" in options
        ? options.converter
        : (typeof root.KeynoteConverter === "function"
          ? new root.KeynoteConverter({ fetchImpl: this.fetchImpl })
          : null);
      this.sendMessage = "sendMessage" in options
        ? options.sendMessage
        : (message) => root.BrowserApi?.sendMessage?.(message);
      this.requestDelayMs = options.requestDelayMs ?? 120;
      this.enabled = true;
      this.settings = {};
      this.injectedButtons = [];
      this.running = false;
    }

    /**
     * 設定を適用して保存ボタンを注入する
     * @param {object} [settings]
     */
    init(settings = {}) {
      this.settings = { ...settings };
      this.enabled = Boolean(settings.bulkMaterialDownloadEnabled ?? true);
      if (!this.enabled) return;
      this.#injectButtons();
    }

    /**
     * 設定を更新する（OFF で注入済みボタンを削除）
     * @param {object} [settings]
     */
    updateSettings(settings = {}) {
      this.settings = { ...settings };
      const wasEnabled = this.enabled;
      this.enabled = Boolean(settings.bulkMaterialDownloadEnabled ?? true);
      if (!this.enabled) {
        this.#removeButtons();
        return;
      }
      if (!wasEnabled) {
        this.#injectButtons();
      }
    }

    destroy() {
      this.#removeButtons();
    }

    /**
     * Location からページ種別と ID を解析する
     * @param {Location | {href?: string} | null | undefined} locationRef
     * @returns {{kind: "page" | "course" | "other", pageId?: string, courseId?: string, href: string}}
     */
    static parseLocation(locationRef) {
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
     * 添付リンクアンカーを解決する（対象外は null）
     * @param {Element | object | null} anchor
     * @param {string} baseHref
     * @returns {{url: string, filename: string, anchor: object} | null}
     */
    static resolveAttachmentAnchor(anchor, baseHref) {
      if (!anchor || anchor.dataset?.manabaExtAction) return null;
      const rawHref = String(anchor.getAttribute?.("href") ?? anchor.href ?? "").trim();
      if (
        !rawHref || rawHref.startsWith("#") ||
        /^(?:javascript|mailto|blob|data):/i.test(rawHref)
      ) {
        return null;
      }
      let parsed;
      try {
        parsed = new URL(rawHref, baseHref);
      } catch {
        return null;
      }
      if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return null;
      const filename = ManabaMaterialBulkDownloader.resolveFilename(anchor, parsed);
      if (!filename) return null;
      return { url: parsed.href.split("#")[0], filename, anchor };
    }

    /**
     * アンカーからファイル名を解決する（download 属性 → URL パス → リンクテキスト）
     * @param {Element | object | null} anchor
     * @param {URL} parsedUrl
     * @returns {string}
     */
    static resolveFilename(anchor, parsedUrl) {
      const downloadAttr = String(anchor?.getAttribute?.("download") || "").trim();
      if (downloadAttr) return downloadAttr;
      const fromUrl = ManabaMaterialBulkDownloader.filenameFromUrl(parsedUrl);
      if (fromUrl) return fromUrl;
      return String(anchor?.textContent || "").trim();
    }

    /**
     * URL パスの最終セグメントからファイル名を取り出す
     * @param {URL} parsedUrl
     * @returns {string}
     */
    static filenameFromUrl(parsedUrl) {
      try {
        const segment = parsedUrl.pathname.split("/").filter(Boolean).pop() || "";
        return decodeURIComponent(segment);
      } catch {
        return "";
      }
    }

    /**
     * HTML ログイン応答かどうかを判定する（.html/.htm 自体は除外）
     * @param {{contentType?: string, bytes?: Uint8Array, filename?: string}} options
     * @returns {boolean}
     */
    static isLoginHtmlResponse({ contentType, bytes, filename }) {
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
     * ページ HTML から添付リンク一覧を抽出する（DOMParser 優先、文字列解析フォールバック）
     * @param {string} html
     * @param {string} baseUrl
     * @returns {Array<{url: string, filename: string}>}
     */
    static extractAttachmentLinks(html, baseUrl) {
      const source = String(html ?? "");
      if (!source) return [];
      if (typeof globalThis.DOMParser === "function") {
        try {
          const parsed = new DOMParser().parseFromString(source, "text/html");
          const anchors = parsed.querySelectorAll(ATTACHMENT_SELECTOR);
          return ManabaMaterialBulkDownloader.#attachmentsFromAnchors(anchors, baseUrl);
        } catch {
          // パース失敗時は文字列解析フォールバックへ進む
        }
      }
      return ManabaMaterialBulkDownloader.#extractAttachmentsByRegex(source, baseUrl);
    }

    /**
     * ページ HTML からページタイトルを抽出する
     * @param {string} html
     * @returns {string}
     */
    static extractPageTitle(html) {
      const source = String(html ?? "");
      if (!source) return "";
      if (typeof globalThis.DOMParser === "function") {
        try {
          const parsed = new DOMParser().parseFromString(source, "text/html");
          const heading = parsed.querySelector("h1.contents") ??
            parsed.querySelector(".contentsheader h1");
          const title = heading?.textContent?.trim();
          if (title) return title;
        } catch {
          // パース失敗時は文字列解析フォールバックへ進む
        }
      }
      const headingMatch = source.match(
        /<h1[^>]*class="[^"]*contents[^"]*"[^>]*>([\s\S]*?)<\/h1>/i,
      );
      if (headingMatch) {
        return ManabaMaterialBulkDownloader.#decodeEntities(
          headingMatch[1].replace(/<[^>]*>/g, ""),
        ).trim();
      }
      const titleMatch = source.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
      if (titleMatch) {
        return ManabaMaterialBulkDownloader.#decodeEntities(
          titleMatch[1].replace(/<[^>]*>/g, ""),
        ).trim();
      }
      return "";
    }

    /**
     * バイト列を Base64 に変換する
     * @param {Uint8Array} bytes
     * @returns {string}
     */
    static bytesToBase64(bytes) {
      if (typeof root.BrowserApi?.bytesToBase64 === "function") {
        return root.BrowserApi.bytesToBase64(bytes);
      }
      let binary = "";
      const chunkSize = 0x8000;
      for (let i = 0; i < bytes.length; i += chunkSize) {
        binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
      }
      return btoa(binary);
    }

    #injectButtons() {
      if (typeof this.doc?.querySelector !== "function") return;
      const info = ManabaMaterialBulkDownloader.parseLocation(this.loc);
      if (info.kind === "page") {
        this.#injectPageButton(info);
      } else if (info.kind === "course") {
        this.#injectCourseButton(info);
      }
    }

    /**
     * 個別ページの添付資料を ZIP 保存するボタンを注入する
     * @param {{pageId: string, courseId: string, href: string}} info
     */
    #injectPageButton(info) {
      const attachments = this.#collectAttachments();
      if (attachments.length === 0) return;
      if (this.doc.querySelector('[data-manaba-ext-action="bulk-download"]')) return;
      const button = this.#buildButton("page");
      if (!button) return;
      button.addEventListener(
        "click",
        () => this.#runBulkDownload(button, "page", attachments, info),
      );
      const header = this.doc.querySelector(".contentsheader");
      this.#placeButton(button, header);
      this.injectedButtons.push(button);
    }

    /**
     * 一覧ページの全回資料を ZIP 保存するボタンを注入する
     * @param {{courseId: string, href: string}} info
     */
    #injectCourseButton(info) {
      const pageLinks = this.#collectPageLinks();
      if (pageLinks.length === 0) return;
      if (this.doc.querySelector('[data-manaba-ext-action="bulk-download"]')) return;
      const button = this.#buildButton("course");
      if (!button) return;
      button.addEventListener(
        "click",
        () => this.#runBulkDownload(button, "course", pageLinks, info),
      );
      const header = this.doc.querySelector(".contentsheader");
      const table = this.doc.querySelector("table.contentslist");
      if (header && typeof header.insertAdjacentElement === "function") {
        header.insertAdjacentElement("afterend", button);
      } else if (table && typeof table.insertAdjacentElement === "function") {
        table.insertAdjacentElement("beforebegin", button);
      } else if (table?.parentNode && typeof table.parentNode.insertBefore === "function") {
        table.parentNode.insertBefore(button, table);
      } else {
        this.#placeButton(button, null);
      }
      this.injectedButtons.push(button);
    }

    /**
     * ボタンをアンカー要素の直後へ配置する
     * @param {Element} button
     * @param {Element | null} anchor
     */
    #placeButton(button, anchor) {
      if (anchor && typeof anchor.insertAdjacentElement === "function") {
        anchor.insertAdjacentElement("afterend", button);
      } else if (anchor && typeof anchor.appendChild === "function") {
        anchor.appendChild(button);
      } else {
        this.doc?.body?.appendChild?.(button);
      }
    }

    /**
     * 現在ページの添付リンクを重複排除して収集する
     * @returns {Array<{url: string, filename: string}>}
     */
    #collectAttachments() {
      if (typeof this.doc?.querySelectorAll !== "function") return [];
      const anchors = this.doc.querySelectorAll(ATTACHMENT_SELECTOR);
      const baseHref = this.loc?.href || "https://cit.manaba.jp/ct/";
      const byUrl = new Map();
      for (const anchor of anchors) {
        const resolved = ManabaMaterialBulkDownloader.resolveAttachmentAnchor(anchor, baseHref);
        if (!resolved) continue;
        if (!byUrl.has(resolved.url)) {
          byUrl.set(resolved.url, { url: resolved.url, filename: resolved.filename });
        }
      }
      return [...byUrl.values()];
    }

    /**
     * 一覧ページの page_* リンクを重複排除して収集する
     * @returns {Array<{url: string, title: string}>}
     */
    #collectPageLinks() {
      if (typeof this.doc?.querySelectorAll !== "function") return [];
      const anchors = this.doc.querySelectorAll(PAGE_LINK_SELECTOR);
      const baseHref = this.loc?.href || "https://cit.manaba.jp/ct/";
      const byUrl = new Map();
      for (const anchor of anchors) {
        const rawHref = String(anchor.getAttribute?.("href") ?? anchor.href ?? "").trim();
        if (!rawHref.startsWith("page_")) continue;
        let resolved;
        try {
          resolved = new URL(rawHref, baseHref).href;
        } catch {
          continue;
        }
        if (!byUrl.has(resolved)) {
          byUrl.set(resolved, {
            url: resolved,
            title: String(anchor.textContent || "").trim(),
          });
        }
      }
      return [...byUrl.values()];
    }

    /**
     * 保存ボタンを組み立てる（テンプレート優先、未読み込み時はフォールバック）
     * @param {"page" | "course"} scope
     * @returns {Element | null}
     */
    #buildButton(scope) {
      if (typeof this.doc?.createElement !== "function") return null;
      const label = scope === "course"
        ? this.#label("courseLabel", "全回の資料をまとめてZIP保存")
        : this.#label("pageLabel", "このページの資料をZIP保存");
      let button = this.#cloneTemplate("template.manaba-ext-bulk-download-btn-tpl");
      if (!button) {
        button = this.doc.createElement("button");
        button.type = "button";
      }
      button.dataset.manabaExtAction = "bulk-download";
      button.dataset.scope = scope;
      button.dataset.state = "ready";
      button.textContent = label;
      button.disabled = false;
      return button;
    }

    /**
     * ZIP 保存を実行する（二重実行防止・進行状況表示付き）
     * @param {Element} button
     * @param {"page" | "course"} scope
     * @param {Array<object>} payload
     * @param {{pageId?: string, courseId?: string}} info
     */
    async #runBulkDownload(button, scope, payload, info) {
      if (this.running || button.dataset.state === "loading") return;
      this.running = true;
      const originalLabel = button.textContent;
      try {
        button.dataset.state = "loading";
        button.disabled = true;
        const entries = scope === "course"
          ? await this.#collectCourseEntries(payload, button)
          : await this.#collectPageEntries(payload, button);
        if (entries.length === 0) throw new Error("no_entries");
        button.textContent = this.#label("zippingLabel", "ZIP生成中…");
        if (typeof root.ZipWriter?.build !== "function") {
          throw new Error("zip_writer_unavailable");
        }
        const zipBytes = await root.ZipWriter.build(entries);
        const filename = scope === "course"
          ? `manaba-materials-course-${info.courseId}.zip`
          : `manaba-materials-page-${info.pageId}.zip`;
        await this.#saveZip(zipBytes, filename);
      } catch (error) {
        this.#notifyError(error);
      } finally {
        this.running = false;
        button.dataset.state = "ready";
        button.disabled = false;
        button.textContent = originalLabel;
      }
    }

    /**
     * 個別ページの添付を順次取得して ZIP エントリ化する
     * @param {Array<{url: string, filename: string}>} attachments
     * @param {Element} button
     * @returns {Promise<Array<{name: string, data: Uint8Array}>>}
     */
    async #collectPageEntries(attachments, button) {
      const entries = [];
      const total = attachments.length;
      for (let i = 0; i < total; i++) {
        const attachment = attachments[i];
        button.textContent = `${i + 1}/${total} ${this.#label("fetchingLabel", "取得中…")}`;
        const bytes = await this.#fetchBytes(attachment.url, attachment.filename);
        if (!bytes) continue;
        const entry = await this.#buildEntry(attachment.filename, bytes);
        if (entry) entries.push(entry);
        await this.#sleep();
      }
      return entries;
    }

    /**
     * 一覧ページの各回を順次取得して回ごとのディレクトリに ZIP エントリ化する
     * @param {Array<{url: string, title: string}>} pageLinks
     * @param {Element} button
     * @returns {Promise<Array<{name: string, data: Uint8Array}>>}
     */
    async #collectCourseEntries(pageLinks, button) {
      const entries = [];
      const total = pageLinks.length;
      for (let i = 0; i < total; i++) {
        const page = pageLinks[i];
        button.textContent = `${i + 1}/${total} ${
          this.#label("fetchingPageLabel", "ページ取得中…")
        }`;
        const html = await this.#fetchText(page.url);
        if (html === null) continue;
        const title = ManabaMaterialBulkDownloader.extractPageTitle(html) || page.title ||
          `page_${i + 1}`;
        const directory = `${String(i + 1).padStart(2, "0")}_${
          ManabaMaterialBulkDownloader.#sanitizeDirectoryTitle(title)
        }`;
        const attachments = ManabaMaterialBulkDownloader.extractAttachmentLinks(
          html,
          page.url,
        );
        for (const attachment of attachments) {
          const bytes = await this.#fetchBytes(attachment.url, attachment.filename);
          if (!bytes) continue;
          const entry = await this.#buildEntry(attachment.filename, bytes);
          if (entry) entries.push({ name: `${directory}/${entry.name}`, data: entry.data });
          await this.#sleep();
        }
        await this.#sleep();
      }
      return entries;
    }

    /**
     * .key 変換設定を適用して ZIP エントリを組み立てる（変換失敗時は設定に従う）
     * @param {string} filename
     * @param {Uint8Array} bytes
     * @returns {Promise<{name: string, data: Uint8Array} | null>}
     */
    async #buildEntry(filename, bytes) {
      const alwaysConvert = Boolean(this.settings.alwaysConvertKeyToPdf ?? true);
      const keepOriginal = Boolean(this.settings.keepOriginalKeyOnFail ?? true);
      if (/\.key$/i.test(filename) && alwaysConvert && this.converter) {
        try {
          const result = await this.converter.convert(bytes, { filename });
          if (result?.ok && result.pdfBytes) {
            const pdfBytes = result.pdfBytes instanceof Uint8Array
              ? result.pdfBytes
              : new Uint8Array(result.pdfBytes);
            return { name: filename.replace(/\.key$/i, ".pdf"), data: pdfBytes };
          }
        } catch {
          // 変換失敗時は keepOriginalKeyOnFail の設定に従う
        }
        if (!keepOriginal) return null;
      }
      return { name: filename, data: bytes };
    }

    /**
     * ファイルを取得する（HTML ログイン応答・HTTP エラーは null で拒否）
     * @param {string} url
     * @param {string} filename
     * @returns {Promise<Uint8Array | null>}
     */
    async #fetchBytes(url, filename) {
      let response;
      try {
        response = await this.fetchImpl(url, { credentials: "include" });
      } catch {
        return null;
      }
      if (!response?.ok) return null;
      let bytes;
      try {
        bytes = new Uint8Array(await response.arrayBuffer());
      } catch {
        return null;
      }
      const contentType = String(response.headers?.get?.("content-type") || "");
      if (
        ManabaMaterialBulkDownloader.isLoginHtmlResponse({ contentType, bytes, filename })
      ) {
        return null;
      }
      return bytes;
    }

    /**
     * ページ HTML を取得する
     * @param {string} url
     * @returns {Promise<string | null>}
     */
    async #fetchText(url) {
      try {
        const response = await this.fetchImpl(url, { credentials: "include" });
        if (!response?.ok) return null;
        return await response.text();
      } catch {
        return null;
      }
    }

    /**
     * ZIP バイト列を背景送信で保存する（失敗・未対応時は Blob URL フォールバック）
     * @param {Uint8Array} bytes
     * @param {string} filename
     */
    async #saveZip(bytes, filename) {
      const bytesBase64 = ManabaMaterialBulkDownloader.bytesToBase64(bytes);
      if (typeof this.sendMessage === "function") {
        try {
          const result = await this.sendMessage({
            type: "DOWNLOAD_BYTES",
            bytesBase64,
            filename,
            mimeType: "application/zip",
          });
          if (result?.ok !== false) return;
        } catch {
          // 背景送信が使えない場合は <a download> フォールバックへ進む
        }
      }
      this.#saveViaAnchor(bytes, filename);
    }

    /**
     * Blob URL を使った <a download> フォールバック保存
     * @param {Uint8Array} bytes
     * @param {string} filename
     */
    #saveViaAnchor(bytes, filename) {
      if (typeof this.doc?.createElement !== "function") return;
      if (typeof globalThis.URL?.createObjectURL !== "function") return;
      if (typeof Blob !== "function") return;
      const blob = new Blob([bytes], { type: "application/zip" });
      const objectUrl = globalThis.URL.createObjectURL(blob);
      const anchor = this.doc.createElement("a");
      anchor.href = objectUrl;
      anchor.download = filename;
      anchor.dataset.manabaExtAction = "bulk-download-fallback";
      this.doc.body?.appendChild?.(anchor);
      anchor.click?.();
      anchor.remove?.();
      globalThis.URL.revokeObjectURL?.(objectUrl);
    }

    /**
     * エラーをトースト通知する
     * @param {unknown} error
     */
    #notifyError(error) {
      const message = error instanceof Error && error.message === "no_entries"
        ? this.#label("emptyMessage", "保存できる資料がありませんでした")
        : this.#label("errorMessage", "資料のZIP保存に失敗しました");
      if (typeof this.ui?.showToast === "function") {
        this.ui.showToast(message, "error");
      } else if (typeof this.ui?.showFormattedToast === "function") {
        this.ui.showFormattedToast(message, {}, "error");
      }
    }

    /**
     * リクエスト間隔を空ける
     * @returns {Promise<void>}
     */
    #sleep() {
      if (this.requestDelayMs <= 0) return Promise.resolve();
      return new Promise((resolve) => globalThis.setTimeout(resolve, this.requestDelayMs));
    }

    #removeButtons() {
      for (const button of this.injectedButtons) {
        button?.remove?.();
      }
      this.injectedButtons = [];
      this.doc?.querySelectorAll?.('[data-manaba-ext-action="bulk-download"]')?.forEach?.(
        (el) => el.remove?.(),
      );
    }

    /**
     * テンプレートをクローンする（uiManager.templatesRoot 優先、documentRef フォールバック）
     * @param {string} selector
     * @returns {Element | null}
     */
    #cloneTemplate(selector) {
      for (const rootEl of [this.ui?.templatesRoot, this.doc]) {
        const template = rootEl?.querySelector?.(selector);
        const first = template?.content?.firstElementChild;
        if (first && typeof first.cloneNode === "function") {
          return first.cloneNode(true);
        }
      }
      return null;
    }

    /**
     * config 由来のラベルを取得する
     * @param {string} key
     * @param {string} fallback
     * @returns {string}
     */
    #label(key, fallback) {
      return this.config?.bulkDownload?.[key] || this.config?.ui?.[key] || fallback;
    }

    /**
     * パース済みアンカー一覧から添付を組み立てる
     * @param {ArrayLike<Element>} anchors
     * @param {string} baseUrl
     * @returns {Array<{url: string, filename: string}>}
     */
    static #attachmentsFromAnchors(anchors, baseUrl) {
      const results = [];
      const seen = new Set();
      for (const anchor of anchors) {
        const resolved = ManabaMaterialBulkDownloader.resolveAttachmentAnchor(anchor, baseUrl);
        if (!resolved || seen.has(resolved.url)) continue;
        seen.add(resolved.url);
        results.push({ url: resolved.url, filename: resolved.filename });
      }
      return results;
    }

    /**
     * DOMParser が無い環境向けの添付リンク文字列解析フォールバック
     * @param {string} source
     * @param {string} baseUrl
     * @returns {Array<{url: string, filename: string}>}
     */
    static #extractAttachmentsByRegex(source, baseUrl) {
      const results = [];
      const seen = new Set();
      const containerPattern =
        /<([a-z0-9]+)[^>]*class="[^"]*(?:inlineattachment|inlineaf-description|iadroppedfiles|pageattachments|attachments)[^"]*"[^>]*>([\s\S]*?)<\/\1>/gi;
      for (const containerMatch of source.matchAll(containerPattern)) {
        const anchorPattern = /<a[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/gi;
        for (const anchorMatch of containerMatch[2].matchAll(anchorPattern)) {
          const fakeAnchor = {
            dataset: {},
            textContent: anchorMatch[2].replace(/<[^>]*>/g, ""),
            getAttribute: (name) => (name === "href" ? anchorMatch[1] : null),
          };
          const resolved = ManabaMaterialBulkDownloader.resolveAttachmentAnchor(
            fakeAnchor,
            baseUrl,
          );
          if (!resolved || seen.has(resolved.url)) continue;
          seen.add(resolved.url);
          results.push({ url: resolved.url, filename: resolved.filename });
        }
      }
      return results;
    }

    /**
     * 代表的な HTML エンティティをデコードする
     * @param {string} text
     * @returns {string}
     */
    static #decodeEntities(text) {
      return String(text ?? "")
        .replace(/&#x([0-9a-fA-F]+);/g, (_, hex) => String.fromCodePoint(parseInt(hex, 16)))
        .replace(/&#(\d+);/g, (_, code) => String.fromCodePoint(Number(code)))
        .replace(/&lt;/g, "<")
        .replace(/&gt;/g, ">")
        .replace(/&quot;/g, '"')
        .replace(/&apos;/g, "'")
        .replace(/&nbsp;/g, " ")
        .replace(/&amp;/g, "&");
    }

    /**
     * ディレクトリ名に使えない記号を置換したタイトルを返す
     * @param {string} title
     * @returns {string}
     */
    static #sanitizeDirectoryTitle(title) {
      const sanitized = String(title ?? "")
        .replace(/[\\/:*?"<>|]/g, "_")
        .trim()
        .slice(0, 50);
      return sanitized || "untitled";
    }
  }

  root.ManabaMaterialBulkDownloader = ManabaMaterialBulkDownloader;
})();
