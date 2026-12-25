// content/content_navigator.js — manaba コンテンツの前後ナビ（前後リンク・全ページジャンプ）

(() => {
  const root = globalThis.ManabaExt ?? (globalThis.ManabaExt = {});

  const CACHE_PREFIX = "manabaExtContentList:";
  const memoryCache = new Map();

  /**
   * /ct/page_* ページに前後コンテンツへのナビゲーションを注入するクラス
   */
  class ManabaContentNavigator {
    /**
     * @param {object} config
     * @param {{
     *   documentRef?: Document,
     *   locationRef?: Location,
     *   fetchImpl?: typeof fetch,
     *   uiManager?: object
     * }} [options]
     */
    constructor(config, options = {}) {
      this.config = config;
      this.ui = options.uiManager || null;
      this.doc = options.documentRef || globalThis.document;
      this.loc = options.locationRef || globalThis.location;
      this.fetchImpl = options.fetchImpl || globalThis.fetch?.bind(globalThis);
      this.enabled = true;
      this.injectedNavs = [];
      this.refreshPromise = null;
    }

    /**
     * 設定を適用してナビを注入する
     * @param {object} [settings]
     */
    async init(settings = {}) {
      this.enabled = Boolean(settings.contentNavEnabled ?? true);
      if (!this.enabled) return;
      await this.#refresh();
    }

    /**
     * 設定を更新する（OFF で注入済みナビを削除）
     * @param {object} [settings]
     */
    updateSettings(settings = {}) {
      const wasEnabled = this.enabled;
      this.enabled = Boolean(settings.contentNavEnabled ?? true);
      if (!this.enabled) {
        this.#removeNavs();
        return;
      }
      if (!wasEnabled) {
        void this.#refresh();
      }
    }

    destroy() {
      this.#removeNavs();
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
     * コースコンテンツ一覧 HTML から順序付きページ一覧を抽出する
     * @param {string} html
     * @returns {Array<{href: string, title: string}>}
     */
    static extractContentList(html) {
      const source = String(html ?? "");
      if (!source) return [];
      if (typeof globalThis.DOMParser === "function") {
        try {
          const parsed = new DOMParser().parseFromString(source, "text/html");
          const anchors = parsed.querySelectorAll(
            "table.contentslist td.about-contents a[href^='page_']",
          );
          return ManabaContentNavigator.#entriesFromAnchors(anchors);
        } catch {
          // パース失敗時は文字列解析フォールバックへ進む
        }
      }
      return ManabaContentNavigator.#extractContentListByRegex(source);
    }

    /**
     * 一覧と現在ページから前後エントリを計算する
     * @param {Array<{href: string, title: string}>} entries
     * @param {string} currentHref
     * @returns {{index: number, current: object | null, prev: object | null, next: object | null}}
     */
    static computeNeighbors(entries, currentHref) {
      const list = Array.isArray(entries) ? entries : [];
      let currentPath = String(currentHref ?? "");
      try {
        currentPath = new URL(currentHref).pathname;
      } catch {
        // そのまま比較に使用する
      }
      const index = list.findIndex((entry) => {
        let entryPath = String(entry?.href ?? "");
        try {
          entryPath = new URL(entry.href, currentHref).pathname;
        } catch {
          // そのまま比較に使用する
        }
        return currentPath === entryPath || currentPath.startsWith(`${entryPath}_`);
      });
      if (index === -1) {
        return { index: -1, current: null, prev: null, next: null };
      }
      return {
        index,
        current: list[index],
        prev: index > 0 ? list[index - 1] : null,
        next: index < list.length - 1 ? list[index + 1] : null,
      };
    }

    /**
     * ナビを再注入する（同時再入は既存の Promise を共有する）
     * @returns {Promise<void>}
     */
    #refresh() {
      if (this.refreshPromise) return this.refreshPromise;
      const promise = this.#refreshInternal();
      this.refreshPromise = promise;
      const clear = () => {
        if (this.refreshPromise === promise) this.refreshPromise = null;
      };
      promise.then(clear, clear);
      return promise;
    }

    /**
     * 一覧を取得してナビを注入する（ベストエフォート・失敗時は何もしない）
     * @returns {Promise<void>}
     */
    async #refreshInternal() {
      try {
        const info = ManabaContentNavigator.parseLocation(this.loc);
        if (info.kind !== "page" || !info.courseId) return;
        const entries = await this.#loadContentList(info.courseId);
        if (!this.enabled) return;
        const neighbors = ManabaContentNavigator.computeNeighbors(entries, info.href);
        this.#injectNavs(entries, neighbors);
      } catch {
        // ナビは補助機能のため、取得・注入の失敗は握りつぶす
      }
    }

    /**
     * コース一覧ページを取得する（sessionStorage / メモリにキャッシュ、失敗時は背景フォールバック）
     * @param {string} courseId
     * @returns {Promise<Array<{href: string, title: string}>>}
     */
    async #loadContentList(courseId) {
      const cacheKey = `${CACHE_PREFIX}${courseId}`;
      const cached = ManabaContentNavigator.#readCache(cacheKey);
      if (cached) return cached;

      const courseUrl = ManabaContentNavigator.#coursePageUrl(this.loc, courseId);
      let html = "";
      try {
        const response = await this.fetchImpl(courseUrl, { credentials: "include" });
        if (!response?.ok) throw new Error(`HTTP ${response?.status}`);
        html = await response.text();
      } catch {
        html = await this.#fetchViaBackground(courseUrl);
      }
      const entries = ManabaContentNavigator.extractContentList(html);
      ManabaContentNavigator.#writeCache(cacheKey, entries);
      return entries;
    }

    /**
     * 背景スクリプト経由で HTML を取得するフォールバック
     * @param {string} url
     * @returns {Promise<string>}
     */
    async #fetchViaBackground(url) {
      const browserApi = root.BrowserApi;
      if (typeof browserApi?.sendMessage !== "function") return "";
      try {
        const result = await browserApi.sendMessage({ type: "FETCH_MANABA_HTML", url });
        if (typeof result === "string") return result;
        if (typeof result?.html === "string") return result.html;
      } catch {
        // フォールバックも失敗した場合は空文字を返す
      }
      return "";
    }

    /**
     * .contentsheader 直後と .articlebody 直後にナビを注入する
     * @param {Array<{href: string, title: string}>} entries
     * @param {{current: object | null, prev: object | null, next: object | null}} neighbors
     */
    #injectNavs(entries, neighbors) {
      if (typeof this.doc?.querySelector !== "function") return;
      this.#removeNavs();
      const targets = [
        this.doc.querySelector(".contentsheader"),
        this.doc.querySelector(".articlebody"),
      ].filter(Boolean);
      for (const target of targets) {
        const nav = this.#buildNav(entries, neighbors);
        if (!nav) continue;
        if (typeof target.insertAdjacentElement === "function") {
          target.insertAdjacentElement("afterend", nav);
        } else if (typeof target.appendChild === "function") {
          target.appendChild(nav);
        } else {
          continue;
        }
        this.injectedNavs.push(nav);
      }
    }

    /**
     * ナビ要素を組み立てる（テンプレート優先、未読み込み時は最小限のフォールバック）
     * @param {Array<{href: string, title: string}>} entries
     * @param {{current: object | null, prev: object | null, next: object | null}} neighbors
     * @returns {Element | null}
     */
    #buildNav(entries, neighbors) {
      if (typeof this.doc?.createElement !== "function") return null;
      const cloned = this.#cloneTemplate("template.manaba-ext-content-nav-tpl");
      let nav;
      let prevLink;
      let select;
      let nextLink;
      if (cloned) {
        nav = cloned;
        prevLink = nav.querySelector?.('[data-manaba-ext-field="prev"]');
        select = nav.querySelector?.('[data-manaba-ext-field="page-select"]');
        nextLink = nav.querySelector?.('[data-manaba-ext-field="next"]');
      } else {
        nav = this.doc.createElement("nav");
        nav.setAttribute(
          "aria-label",
          this.#label("navAriaLabel", "コンテンツ前後ナビ"),
        );
        prevLink = this.doc.createElement("a");
        prevLink.dataset.manabaExtField = "prev";
        const jumpLabel = this.doc.createElement("label");
        select = this.doc.createElement("select");
        select.dataset.manabaExtField = "page-select";
        jumpLabel.appendChild(select);
        nextLink = this.doc.createElement("a");
        nextLink.dataset.manabaExtField = "next";
        nav.appendChild(prevLink);
        nav.appendChild(jumpLabel);
        nav.appendChild(nextLink);
      }
      if (!nav || !prevLink || !select || !nextLink) return null;

      nav.dataset.manabaExtContentNav = "";
      nav.dataset.state = "ready";

      this.#applyNeighborLink(
        prevLink,
        neighbors.prev,
        this.#label("prevLabel", "← 前のページ"),
      );
      this.#applyNeighborLink(
        nextLink,
        neighbors.next,
        this.#label("nextLabel", "次のページ →"),
      );

      if (typeof select.replaceChildren === "function") {
        select.replaceChildren();
      } else {
        while (select.firstChild) select.removeChild(select.firstChild);
      }
      for (const entry of entries) {
        const option = this.doc.createElement("option");
        option.value = this.#resolveHref(entry.href);
        option.textContent = entry.title || entry.href;
        if (neighbors.current && entry === neighbors.current) {
          option.selected = true;
        }
        select.appendChild(option);
      }
      select.value = neighbors.current ? this.#resolveHref(neighbors.current.href) : "";
      select.setAttribute("aria-label", this.#label("jumpLabel", "ページを選択"));
      select.addEventListener("change", () => {
        const target = select.value;
        if (!target) return;
        if (typeof this.loc?.assign === "function") {
          this.loc.assign(target);
        } else if (this.loc) {
          this.loc.href = target;
        }
      });

      return nav;
    }

    /**
     * 前後リンクへラベル・href・無効状態を適用する
     * @param {Element} link
     * @param {{href: string} | null} target
     * @param {string} label
     */
    #applyNeighborLink(link, target, label) {
      link.textContent = label;
      if (target) {
        link.dataset.state = "ready";
        link.removeAttribute("aria-disabled");
        link.setAttribute("href", this.#resolveHref(target.href));
      } else {
        link.dataset.state = "disabled";
        link.setAttribute("aria-disabled", "true");
        link.removeAttribute("href");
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

    #removeNavs() {
      for (const nav of this.injectedNavs) {
        nav?.remove?.();
      }
      this.injectedNavs = [];
      this.doc?.querySelectorAll?.("[data-manaba-ext-content-nav]")?.forEach?.((nav) => {
        nav.remove?.();
      });
    }

    /**
     * 相対 href を絶対 URL に解決する
     * @param {string} href
     * @returns {string}
     */
    #resolveHref(href) {
      try {
        return new URL(href, this.loc?.href).href;
      } catch {
        return String(href ?? "");
      }
    }

    /**
     * config 由来のラベルを取得する
     * @param {string} key
     * @param {string} fallback
     * @returns {string}
     */
    #label(key, fallback) {
      return this.config?.contentNav?.[key] || this.config?.ui?.[key] || fallback;
    }

    /**
     * アンカー一覧からエントリを組み立てる
     * @param {ArrayLike<Element>} anchors
     * @returns {Array<{href: string, title: string}>}
     */
    static #entriesFromAnchors(anchors) {
      const entries = [];
      for (const anchor of anchors) {
        const href = String(anchor.getAttribute?.("href") ?? "").trim();
        if (!href.startsWith("page_")) continue;
        entries.push({
          href,
          title: String(anchor.textContent ?? "").trim(),
        });
      }
      return entries;
    }

    /**
     * DOMParser が無い環境向けの文字列解析フォールバック
     * @param {string} source
     * @returns {Array<{href: string, title: string}>}
     */
    static #extractContentListByRegex(source) {
      const entries = [];
      const cellPattern = /<td[^>]*class="[^"]*about-contents[^"]*"[^>]*>([\s\S]*?)<\/td>/gi;
      for (const cellMatch of source.matchAll(cellPattern)) {
        const anchorMatch = cellMatch[1].match(
          /<a[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/i,
        );
        if (!anchorMatch) continue;
        const href = anchorMatch[1].trim();
        if (!href.startsWith("page_")) continue;
        const title = ManabaContentNavigator.#decodeEntities(
          anchorMatch[2].replace(/<[^>]*>/g, ""),
        ).trim();
        entries.push({ href, title });
      }
      return entries;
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
     * コース一覧ページの URL を組み立てる
     * @param {Location | {href?: string} | null | undefined} locationRef
     * @param {string} courseId
     * @returns {string}
     */
    static #coursePageUrl(locationRef, courseId) {
      try {
        const url = new URL(locationRef?.href ?? "https://cit.manaba.jp/ct/");
        return new URL(`/ct/course_${courseId}_page`, url.origin).href;
      } catch {
        return `https://cit.manaba.jp/ct/course_${courseId}_page`;
      }
    }

    /**
     * キャッシュからエントリを読み出す（メモリ優先、sessionStorage フォールバック）
     * @param {string} key
     * @returns {Array<{href: string, title: string}> | null}
     */
    static #readCache(key) {
      if (memoryCache.has(key)) return memoryCache.get(key);
      try {
        const raw = globalThis.sessionStorage?.getItem(key);
        if (raw) {
          const parsed = JSON.parse(raw);
          if (Array.isArray(parsed)) {
            memoryCache.set(key, parsed);
            return parsed;
          }
        }
      } catch {
        // storage が利用できない環境ではメモリのみ使用する
      }
      return null;
    }

    /**
     * キャッシュへエントリを書き出す
     * @param {string} key
     * @param {Array<{href: string, title: string}>} entries
     */
    static #writeCache(key, entries) {
      memoryCache.set(key, entries);
      try {
        globalThis.sessionStorage?.setItem(key, JSON.stringify(entries));
      } catch {
        // storage が利用できない環境ではメモリのみ使用する
      }
    }
  }

  root.ManabaContentNavigator = ManabaContentNavigator;
})();
