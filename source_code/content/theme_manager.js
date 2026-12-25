// content/theme_manager.js — FOUC なしのダークモード適用を担うテーママネージャ
//
// document_start の最速タイミングで localStorage キャッシュから同期的にテーマを適用し
// （applyCachedSync）、設定読み込み完了後は init / updateSettings で正式なテーマを適用する。
// テーマ状態は documentElement の data-manaba-ext-theme 属性で管理し、CSS 側は
// html[data-manaba-ext-theme="dark"] セレクタで連動する。

(() => {
  const root = globalThis.ManabaExt ?? (globalThis.ManabaExt = {});

  const THEME_MODES = new Set(["light", "dark", "system"]);
  const THEME_CACHE_KEY = "manabaExtThemeCache";
  const DARK_SCHEME_QUERY = "(prefers-color-scheme: dark)";

  function defaultLocalStorage() {
    try {
      return globalThis.localStorage ?? null;
    } catch {
      return null;
    }
  }

  function defaultMatchMedia(query) {
    try {
      return typeof globalThis.matchMedia === "function" ? globalThis.matchMedia(query) : null;
    } catch {
      return null;
    }
  }

  /**
   * ダークモードの適用状態を管理するクラス。
   * テーマモード（light / dark / system）の解決・data 属性への反映・
   * localStorage キャッシュ・OS テーマ変更の追従を一手に担う。
   */
  class ManabaThemeManager {
    /**
     * @param {object} config
     * @param {{
     *   documentRef?: Document,
     *   localStorageRef?: Storage | null,
     *   matchMediaImpl?: (query: string) => MediaQueryList | null
     * }} [options]
     */
    constructor(config, options = {}) {
      this.config = config;
      this.doc = options.documentRef || globalThis.document;
      this.storage = options.localStorageRef ?? defaultLocalStorage();
      this.matchMediaImpl = options.matchMediaImpl || defaultMatchMedia;
      this.themeMode = "light";
      this.mediaQueryList = null;
      this.boundMediaChangeHandler = () => {
        if (this.themeMode !== "system") return;
        this.#applyResolvedTheme();
      };
    }

    get cacheKey() {
      return this.config?.storageKeys?.themeCache || THEME_CACHE_KEY;
    }

    /**
     * テーマモードを正規化する。"light" / "dark" / "system" 以外は "light"。
     * @param {unknown} value
     * @returns {"light" | "dark" | "system"}
     */
    static normalizeThemeMode(value) {
      return THEME_MODES.has(value) ? value : "light";
    }

    /**
     * document_start の最速タイミングで同期実行されることを想定したキャッシュ適用。
     * localStorage の例外（プライベートモード等）は安全に無視する。
     */
    applyCachedSync() {
      const cached = this.#readCache();
      if (cached) {
        this.themeMode = ManabaThemeManager.normalizeThemeMode(cached);
      }
      this.#applyResolvedTheme();
    }

    init(settings = {}) {
      this.updateSettings(settings);
    }

    updateSettings(settings = {}) {
      this.themeMode = ManabaThemeManager.normalizeThemeMode(settings.themeMode);
      this.#writeCache(this.themeMode);
      this.#applyResolvedTheme();
      if (this.themeMode === "system") {
        this.#registerMediaListener();
      } else {
        this.#unregisterMediaListener();
      }
    }

    destroy() {
      this.#unregisterMediaListener();
      const dataset = this.doc?.documentElement?.dataset;
      if (dataset) {
        delete dataset.manabaExtTheme;
      }
    }

    /**
     * 現在の設定と OS の配色設定から解決されるテーマを返す
     * @returns {"light" | "dark"}
     */
    getResolvedTheme() {
      if (this.themeMode === "dark") return "dark";
      if (this.themeMode === "system") {
        return this.#prefersDark() ? "dark" : "light";
      }
      return "light";
    }

    #prefersDark() {
      try {
        const mql = this.matchMediaImpl?.(DARK_SCHEME_QUERY);
        return Boolean(mql?.matches);
      } catch {
        return false;
      }
    }

    #applyResolvedTheme() {
      const dataset = this.doc?.documentElement?.dataset;
      if (!dataset) return;
      dataset.manabaExtTheme = this.getResolvedTheme();
    }

    #registerMediaListener() {
      this.#unregisterMediaListener();
      let mql = null;
      try {
        mql = this.matchMediaImpl?.(DARK_SCHEME_QUERY) ?? null;
      } catch {
        mql = null;
      }
      if (!mql) return;
      this.mediaQueryList = mql;
      if (typeof mql.addEventListener === "function") {
        mql.addEventListener("change", this.boundMediaChangeHandler);
      } else if (typeof mql.addListener === "function") {
        // 旧式 Safari 向けの後方互換
        mql.addListener(this.boundMediaChangeHandler);
      }
    }

    #unregisterMediaListener() {
      const mql = this.mediaQueryList;
      if (!mql) return;
      if (typeof mql.removeEventListener === "function") {
        mql.removeEventListener("change", this.boundMediaChangeHandler);
      } else if (typeof mql.removeListener === "function") {
        mql.removeListener(this.boundMediaChangeHandler);
      }
      this.mediaQueryList = null;
    }

    #readCache() {
      try {
        const value = this.storage?.getItem?.(this.cacheKey);
        return typeof value === "string" ? value : "";
      } catch {
        return "";
      }
    }

    #writeCache(mode) {
      try {
        this.storage?.setItem?.(this.cacheKey, mode);
      } catch {
        // キャッシュ保存の失敗はテーマ適用に影響しない
      }
    }
  }

  root.ManabaThemeManager = ManabaThemeManager;
})();
