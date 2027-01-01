// content/theme_manager.ts — FOUC なしのダークモード適用を担うテーママネージャ
//
// document_start の最速タイミングで localStorage キャッシュから同期的にテーマを適用し
// （applyCachedSync）、設定読み込み完了後は init / updateSettings で正式なテーマを適用する。
// テーマ状態は documentElement の data-manaba-ext-theme 属性で管理し、CSS 側は
// html[data-manaba-ext-theme="dark"] セレクタで連動する。

import type { ExtensionConfig, ResolvedTheme, ThemeMode, UserSettings } from "../types/config.ts";

const THEME_CACHE_KEY = "manabaExtThemeCache";
const DARK_SCHEME_QUERY = "(prefers-color-scheme: dark)";

export interface ThemeMediaQueryListLike {
  matches: boolean;
  addEventListener?: (type: string, listener: (event: MediaQueryListEvent) => void) => void;
  removeEventListener?: (type: string, listener: (event: MediaQueryListEvent) => void) => void;
  addListener?: (listener: (event: MediaQueryListEvent) => void) => void;
  removeListener?: (listener: (event: MediaQueryListEvent) => void) => void;
}

export interface ThemeStorageLike {
  getItem?: (key: string) => string | null;
  setItem?: (key: string, value: string) => void;
}

interface ThemeDocumentLike {
  documentElement?: {
    dataset?: Record<string, string | undefined>;
  } | null;
}

export interface ManabaThemeManagerOptions {
  documentRef?: ThemeDocumentLike;
  localStorageRef?: ThemeStorageLike | null;
  matchMediaImpl?: (query: string) => ThemeMediaQueryListLike | null;
}

function defaultLocalStorage(): Storage | null {
  try {
    return globalThis.localStorage ?? null;
  } catch {
    return null;
  }
}

function defaultMatchMedia(query: string): MediaQueryList | null {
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
export class ManabaThemeManager {
  config: Partial<ExtensionConfig> | null | undefined;
  doc: ThemeDocumentLike | undefined;
  storage: ThemeStorageLike | null;
  matchMediaImpl: (query: string) => ThemeMediaQueryListLike | null;
  themeMode: ThemeMode;
  mediaQueryList: ThemeMediaQueryListLike | null;
  boundMediaChangeHandler: () => void;

  constructor(config?: Partial<ExtensionConfig> | null, options: ManabaThemeManagerOptions = {}) {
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

  get cacheKey(): string {
    return this.config?.storageKeys?.themeCache || THEME_CACHE_KEY;
  }

  /**
   * テーマモードを正規化する。"light" / "dark" / "system" 以外は "light"。
   */
  static normalizeThemeMode(value: unknown): ThemeMode {
    if (value === "light" || value === "dark" || value === "system") {
      return value;
    }
    return "light";
  }

  /**
   * document_start の最速タイミングで同期実行されることを想定したキャッシュ適用。
   * localStorage の例外（プライベートモード等）は安全に無視する。
   */
  applyCachedSync(): void {
    const cached = this.#readCache();
    if (cached) {
      this.themeMode = ManabaThemeManager.normalizeThemeMode(cached);
    }
    this.#applyResolvedTheme();
  }

  init(settings: Partial<UserSettings> = {}): void {
    this.updateSettings(settings);
  }

  updateSettings(settings: Partial<UserSettings> = {}): void {
    this.themeMode = ManabaThemeManager.normalizeThemeMode(settings.themeMode);
    this.#writeCache(this.themeMode);
    this.#applyResolvedTheme();
    if (this.themeMode === "system") {
      this.#registerMediaListener();
    } else {
      this.#unregisterMediaListener();
    }
  }

  destroy(): void {
    this.#unregisterMediaListener();
    const dataset = this.doc?.documentElement?.dataset;
    if (dataset) {
      delete dataset.manabaExtTheme;
    }
  }

  /**
   * 現在の設定と OS の配色設定から解決されるテーマを返す
   */
  getResolvedTheme(): ResolvedTheme {
    if (this.themeMode === "dark") return "dark";
    if (this.themeMode === "system") {
      return this.#prefersDark() ? "dark" : "light";
    }
    return "light";
  }

  #prefersDark(): boolean {
    try {
      const mql = this.matchMediaImpl?.(DARK_SCHEME_QUERY);
      return Boolean(mql?.matches);
    } catch {
      return false;
    }
  }

  #applyResolvedTheme(): void {
    const dataset = this.doc?.documentElement?.dataset;
    if (!dataset) return;
    dataset.manabaExtTheme = this.getResolvedTheme();
  }

  #registerMediaListener(): void {
    this.#unregisterMediaListener();
    let mql: ThemeMediaQueryListLike | null = null;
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

  #unregisterMediaListener(): void {
    const mql = this.mediaQueryList;
    if (!mql) return;
    if (typeof mql.removeEventListener === "function") {
      mql.removeEventListener("change", this.boundMediaChangeHandler);
    } else if (typeof mql.removeListener === "function") {
      mql.removeListener(this.boundMediaChangeHandler);
    }
    this.mediaQueryList = null;
  }

  #readCache(): string {
    try {
      const value = this.storage?.getItem?.(this.cacheKey);
      return typeof value === "string" ? value : "";
    } catch {
      return "";
    }
  }

  #writeCache(mode: ThemeMode): void {
    try {
      this.storage?.setItem?.(this.cacheKey, mode);
    } catch {
      // キャッシュ保存の失敗はテーマ適用に影響しない
    }
  }
}
