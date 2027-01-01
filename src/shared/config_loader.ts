// shared/config_loader.ts — 外部設定 (config.json) の読み込みとストレージ設定管理

import type { ExtensionConfig, UserSettings } from "../types/config.ts";
import { BrowserApi } from "./browser_api.ts";

export interface ConfigLoadOptions {
  fetchImpl?: typeof fetch;
  configUrl?: string;
  forceReload?: boolean;
}

/**
 * config.json のロードとユーザー設定の読み書きを管理するクラス
 */
export class ConfigLoader {
  static cachedConfig: ExtensionConfig | null = null;

  /**
   * config.json を読み込む（テスト時等はカスタムフェッチを注入可能）
   */
  static async load(options: ConfigLoadOptions = {}): Promise<ExtensionConfig> {
    if (ConfigLoader.cachedConfig && !options.forceReload) {
      return ConfigLoader.cachedConfig;
    }
    const fetchImpl = options.fetchImpl || globalThis.fetch?.bind(globalThis);
    if (!fetchImpl) {
      throw new Error("fetch is not available to load config.json");
    }
    const url = options.configUrl || BrowserApi.getRuntimeUrl("config.json");
    const response = await fetchImpl(url);
    if (!response.ok) {
      throw new Error(`Failed to load config.json (${response.status})`);
    }
    const parsed = (await response.json()) as ExtensionConfig;
    ConfigLoader.cachedConfig = parsed;
    return parsed;
  }

  /**
   * デフォルト設定とストレージ保存済み設定をマージして返す
   */
  static async getSettings(config: ExtensionConfig): Promise<UserSettings> {
    const storageKey = config.storageKeys.settings;
    const stored = await BrowserApi.storageGet(storageKey);
    const saved = (stored?.[storageKey] as Partial<UserSettings> | undefined) || {};
    return {
      ...config.defaults,
      ...saved,
    } as UserSettings;
  }

  /**
   * 設定を部分更新して保存する
   */
  static async saveSettings(
    config: ExtensionConfig,
    partialSettings: Partial<UserSettings>,
  ): Promise<UserSettings> {
    const current = await ConfigLoader.getSettings(config);
    const next: UserSettings = {
      ...current,
      ...partialSettings,
    };
    const storageKey = config.storageKeys.settings;
    await BrowserApi.storageSet({ [storageKey]: next });
    return next;
  }
}
