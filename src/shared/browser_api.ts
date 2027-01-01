// shared/browser_api.ts — Chrome / Edge / Firefox 間の WebExtension API 差異吸収ラッパー

import type {
  RawWebExtensionApi,
  WebExtensionDownloadOptions,
  WebExtensionTab,
  WebExtensionTabCreateOptions,
} from "../types/webextension.ts";

/**
 * コールバック形式の chrome.* API と Promise 形式の browser.* API を統一的に扱うアダプタ
 */
export class BrowserApi {
  static getRawApi(): RawWebExtensionApi | null {
    if (typeof globalThis.browser !== "undefined" && globalThis.browser?.runtime) {
      return globalThis.browser;
    }
    if (typeof globalThis.chrome !== "undefined" && globalThis.chrome?.runtime) {
      return globalThis.chrome;
    }
    return null;
  }

  /**
   * Firefox のネイティブ Promise 版 browser.* API 環境かどうかを判定する。
   * コンテンツスクリプトでは runtime.getBrowserInfo が未定義のため runtime.id も確認する。
   */
  static isFirefoxNative(): boolean {
    return (
      typeof globalThis.browser !== "undefined" &&
      Boolean(globalThis.browser?.runtime?.getBrowserInfo || globalThis.browser?.runtime?.id)
    );
  }

  static callApi<T = unknown>(
    target: object | null | undefined,
    method: string,
    ...args: unknown[]
  ): Promise<T> {
    const candidate = target ? (target as Record<string, unknown>)[method] : undefined;
    if (typeof candidate !== "function") {
      return Promise.reject(new Error(`WebExtension API method not available: ${method}`));
    }
    const fn = candidate as (...fnArgs: unknown[]) => unknown;
    // browser.* (Firefox / Promise対応環境) は引数をそのまま渡すと Promise を返す場合がある
    if (BrowserApi.isFirefoxNative()) {
      try {
        return Promise.resolve(fn.apply(target, args) as T | PromiseLike<T>);
      } catch (err) {
        return Promise.reject(err);
      }
    }
    return new Promise<T>((resolve, reject) => {
      try {
        let settled = false;
        const maybePromise = fn.apply(target, [
          ...args,
          (result: T) => {
            if (settled) return;
            settled = true;
            const raw = BrowserApi.getRawApi();
            const err = raw?.runtime?.lastError;
            if (err) {
              reject(new Error(err.message || String(err)));
            } else {
              resolve(result);
            }
          },
        ]);
        if (maybePromise && typeof (maybePromise as PromiseLike<T>).then === "function") {
          (maybePromise as PromiseLike<T>).then(
            (res) => {
              if (!settled) {
                settled = true;
                resolve(res);
              }
            },
            (err) => {
              if (!settled) {
                settled = true;
                reject(err);
              }
            },
          );
        }
      } catch (err) {
        reject(err);
      }
    });
  }

  static getRuntimeUrl(path: string): string {
    const api = BrowserApi.getRawApi();
    return api?.runtime?.getURL ? api.runtime.getURL(path) : path;
  }

  static async storageGet(
    keys?: string | string[] | Record<string, unknown> | null,
  ): Promise<Record<string, unknown>> {
    const api = BrowserApi.getRawApi();
    return await BrowserApi.callApi<Record<string, unknown>>(api?.storage?.local, "get", keys);
  }

  static async storageSet(items: Record<string, unknown>): Promise<void> {
    const api = BrowserApi.getRawApi();
    await BrowserApi.callApi<void>(api?.storage?.local, "set", items);
  }

  static async storageRemove(keys: string | string[]): Promise<void> {
    const api = BrowserApi.getRawApi();
    await BrowserApi.callApi<void>(api?.storage?.local, "remove", keys);
  }

  static async sendMessage<T = unknown>(message: unknown): Promise<T> {
    const api = BrowserApi.getRawApi();
    return await BrowserApi.callApi<T>(api?.runtime, "sendMessage", message);
  }

  static async download(options: WebExtensionDownloadOptions): Promise<number | undefined> {
    const api = BrowserApi.getRawApi();
    return await BrowserApi.callApi<number | undefined>(api?.downloads, "download", options);
  }

  static async cancelDownload(downloadId: number): Promise<void> {
    const api = BrowserApi.getRawApi();
    await BrowserApi.callApi<void>(api?.downloads, "cancel", downloadId);
  }

  static async eraseDownload(query: { id: number }): Promise<unknown> {
    const api = BrowserApi.getRawApi();
    return await BrowserApi.callApi<unknown>(api?.downloads, "erase", query);
  }

  static async createTab(
    options: WebExtensionTabCreateOptions,
  ): Promise<WebExtensionTab | undefined> {
    const api = BrowserApi.getRawApi();
    return await BrowserApi.callApi<WebExtensionTab | undefined>(api?.tabs, "create", options);
  }

  static bytesToBase64(bytes: Uint8Array): string {
    const chunkSize = 0x8000;
    let binary = "";
    for (let i = 0; i < bytes.length; i += chunkSize) {
      binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
    }
    return btoa(binary);
  }

  static base64ToBytes(base64: string): Uint8Array {
    const binary = atob(base64);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) {
      bytes[i] = binary.charCodeAt(i);
    }
    return bytes;
  }
}
