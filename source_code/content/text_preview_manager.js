// content/text_preview_manager.js — Markdown / コード / テキスト資料の安全プレビュー

(() => {
  const root = globalThis.ManabaExt ?? (globalThis.ManabaExt = {});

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

  /**
   * テキスト系添付リンクへ安全なプレビューボタンを注入するクラス
   */
  class ManabaTextPreviewManager {
    static TARGET_EXTENSIONS = TARGET_EXTENSIONS;

    /**
     * @param {object} config
     * @param {{
     *   documentRef?: Document,
     *   locationRef?: Location,
     *   fetchImpl?: typeof fetch,
     *   uiManager?: object,
     *   openWindow?: typeof window.open,
     *   sendMessage?: (message: object) => Promise<object>,
     *   windowFeatures?: string
     * }} [options]
     */
    constructor(config, options = {}) {
      this.config = config;
      this.ui = options.uiManager || null;
      this.doc = options.documentRef || globalThis.document;
      this.loc = options.locationRef || globalThis.location;
      this.fetchImpl = options.fetchImpl || globalThis.fetch?.bind(globalThis);
      this.openWindow = options.openWindow || globalThis.open?.bind(globalThis);
      this.sendMessage = "sendMessage" in options
        ? options.sendMessage
        : (message) => root.BrowserApi?.sendMessage?.(message);
      this.windowFeatures = options.windowFeatures || DEFAULT_WINDOW_FEATURES;
      this.enabled = true;
      this.previewOpenMode = "tab";
      this.previewTheme = "light";
      this.windowSeq = 0;
      this.injectedButtons = [];
    }

    /**
     * 設定を適用してプレビューボタンを注入する
     * @param {object} [settings]
     */
    init(settings = {}) {
      this.#applySettings(settings);
      if (!this.enabled) return;
      this.injectButtons();
    }

    /**
     * 設定を更新する（OFF で注入済みボタンを削除）
     * @param {object} [settings]
     */
    updateSettings(settings = {}) {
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

    destroy() {
      this.removeButtons();
    }

    /**
     * previewOpenMode を "tab" | "popup" に正規化する
     * @param {string | null | undefined} value
     * @returns {"tab" | "popup"}
     */
    static normalizePreviewOpenMode(value) {
      return value === "popup" ? "popup" : "tab";
    }

    /**
     * ファイル名・URL から拡張子を取り出す
     * @param {string} filenameOrUrl
     * @returns {string}
     */
    static detectExtension(filenameOrUrl) {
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
     * @param {string} filenameOrUrl
     * @returns {boolean}
     */
    static isTargetFilename(filenameOrUrl) {
      return TARGET_EXTENSIONS.has(ManabaTextPreviewManager.detectExtension(filenameOrUrl));
    }

    /**
     * テキスト系添付アンカーを解決する（対象外は null）
     * @param {Element | object | null} anchor
     * @param {string} baseHref
     * @returns {{url: string, filename: string} | null}
     */
    static resolveTextAttachment(anchor, baseHref) {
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

      const downloadAttr = String(anchor.getAttribute?.("download") || "").trim();
      const urlFilename = ManabaTextPreviewManager.#filenameFromUrl(parsed);
      const text = String(anchor.textContent || "").trim();
      const candidates = [downloadAttr, urlFilename, text].filter(Boolean);
      const filename = candidates.find((candidate) =>
        ManabaTextPreviewManager.isTargetFilename(candidate)
      );
      if (!filename) return null;
      return { url: parsed.href.split("#")[0], filename };
    }

    /**
     * 同一コンテナ内に既存のプレビューコントロールがあるか確認する
     * @param {Element | object | null} anchor
     * @returns {boolean}
     */
    static hasExistingPreviewControl(anchor) {
      const container = anchor?.closest?.(
        ".inlineattachment, .inlineaf-description, .iadroppedfiles, .attachments, .pageattachments, li, td, p",
      ) || anchor?.parentElement;
      if (!container || typeof container.querySelector !== "function") return false;
      return Boolean(
        container.querySelector(
          '[data-manaba-ext-action="preview"], [data-manaba-ext-action="text-preview"]',
        ),
      );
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
     * 対象リンクへプレビューボタンを注入する（重複・既存コントロールは除外）
     */
    injectButtons() {
      if (!this.enabled || typeof this.doc?.querySelectorAll !== "function") return;
      const anchors = this.doc.querySelectorAll("a[href]");
      const baseHref = this.loc?.href || "https://cit.manaba.jp/ct/";
      const byUrl = new Map();

      for (const anchor of anchors) {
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
     * @param {string} url
     * @param {string} filename
     * @param {Element | null} [button]
     */
    async openTextPreview(url, filename, button = null) {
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
        if (typeof root.MarkdownRenderer?.buildPreviewHtmlDocument !== "function") {
          throw new Error("markdown_renderer_unavailable");
        }
        const kind = root.MarkdownRenderer.detectKind?.(filename) ?? "text";
        const html = root.MarkdownRenderer.buildPreviewHtmlDocument({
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
    removeButtons() {
      for (const button of this.injectedButtons) {
        button?.remove?.();
      }
      this.injectedButtons = [];
      this.doc?.querySelectorAll?.('[data-manaba-ext-action="text-preview"]')?.forEach?.((el) => {
        el.remove?.();
      });
      this.doc?.querySelectorAll?.("[data-manaba-ext-text-preview-bound]")?.forEach?.((el) => {
        if (el.dataset) delete el.dataset.manabaExtTextPreviewBound;
      });
    }

    #applySettings(settings) {
      this.enabled = Boolean(settings.textPreviewEnabled ?? true);
      this.previewOpenMode = ManabaTextPreviewManager.normalizePreviewOpenMode(
        settings.previewOpenMode,
      );
      this.previewTheme = settings.textPreviewTheme === "dark" ? "dark" : "light";
    }

    /**
     * テキストファイルを取得する（HTML ログイン応答は null で中止）
     * @param {string} url
     * @param {string} filename
     * @returns {Promise<string | null>}
     */
    async #fetchTextFile(url, filename) {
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
      if (ManabaTextPreviewManager.isLoginHtmlResponse({ contentType, bytes, filename })) {
        return null;
      }
      return new TextDecoder("utf-8", { fatal: false }).decode(bytes);
    }

    /**
     * 背景送信でプレビュータブを開く（未対応・失敗時は false）
     * @param {string} html
     * @param {string} filename
     * @returns {Promise<boolean>}
     */
    async #openViaMessage(html, filename) {
      if (typeof this.sendMessage !== "function") return false;
      try {
        const result = await this.sendMessage({
          type: "OPEN_PREVIEW_HTML_TAB",
          html,
          filename,
        });
        return result?.ok !== false;
      } catch {
        return false;
      }
    }

    /**
     * Blob URL でプレビューウィンドウを開く
     * @param {string} html
     * @param {string} name
     * @param {string} [features]
     * @returns {Window | null}
     */
    #openBlobWindow(html, name, features) {
      if (typeof this.openWindow !== "function") return null;
      if (typeof globalThis.URL?.createObjectURL !== "function" || typeof Blob !== "function") {
        return null;
      }
      const blob = new Blob([html], { type: "text/html" });
      const objectUrl = globalThis.URL.createObjectURL(blob);
      return features
        ? this.openWindow(objectUrl, name, features)
        : this.openWindow(objectUrl, name);
    }

    /**
     * プレビューボタンを組み立てる（テンプレート優先、未読み込み時はフォールバック）
     * @param {string} filename
     * @returns {Element | null}
     */
    #buildButton(filename) {
      if (typeof this.doc?.createElement !== "function") return null;
      const label = this.#label("buttonLabel", "テキスト表示");
      const titleTemplate = this.#label("buttonTitle", "{filename} を安全にプレビュー表示");
      let button = this.#cloneTemplate("template.manaba-ext-text-preview-btn-tpl");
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
     * @param {Element | object} anchor
     * @param {Element} button
     */
    #placeButton(anchor, button) {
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
     * @param {string} message
     * @param {string} [tone]
     */
    #notify(message, tone = "info") {
      if (typeof this.ui?.showToast === "function") {
        this.ui.showToast(message, tone);
      } else if (typeof this.ui?.showFormattedToast === "function") {
        this.ui.showFormattedToast(message, {}, tone);
      }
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
      return this.config?.textPreview?.[key] || this.config?.ui?.[key] || fallback;
    }

    /**
     * URL パスの最終セグメントからファイル名を取り出す
     * @param {URL} parsedUrl
     * @returns {string}
     */
    static #filenameFromUrl(parsedUrl) {
      try {
        const segment = parsedUrl.pathname.split("/").filter(Boolean).pop() || "";
        return decodeURIComponent(segment);
      } catch {
        return "";
      }
    }
  }

  root.ManabaTextPreviewManager = ManabaTextPreviewManager;
})();
