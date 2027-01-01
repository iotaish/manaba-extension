export interface WebExtensionLastError {
  message?: string;
}

export interface WebExtensionEvent<T extends (...args: never[]) => unknown> {
  addListener(listener: T): void;
  removeListener?(listener: T): void;
}

export interface WebExtensionDownloadItem {
  id: number;
  tabId?: number;
  url?: string;
  finalUrl?: string;
  filename?: string;
  mime?: string;
  state?: string;
  startTime?: string;
  byExtensionId?: string;
}

export interface WebExtensionDownloadDelta {
  id: number;
  state?: {
    previous?: string;
    current?: string;
  };
}

export interface WebExtensionDownloadOptions {
  url: string;
  filename?: string;
  saveAs?: boolean;
  conflictAction?: string;
}

export interface WebExtensionTab {
  id?: number;
  url?: string;
}

export interface WebExtensionTabCreateOptions {
  url: string;
  active?: boolean;
  openerTabId?: number;
}

export interface WebExtensionMessageSender {
  tab?: WebExtensionTab;
  url?: string;
}

export interface WebExtensionHeadersDetails {
  url: string;
  responseHeaders?: Array<{ name?: string; value?: string }>;
}

export interface WebExtensionStorageChange {
  oldValue?: unknown;
  newValue?: unknown;
}

export interface RawWebExtensionApi {
  runtime?: {
    id?: string;
    lastError?: WebExtensionLastError;
    getBrowserInfo?: () => Promise<unknown>;
    getURL?: (path: string) => string;
    getManifest?: () => { version?: string; [key: string]: unknown };
    sendMessage?: (message: unknown, callback?: (response: unknown) => void) => unknown;
    onInstalled?: WebExtensionEvent<() => void>;
    onMessage?: WebExtensionEvent<
      (
        message: Record<string, unknown>,
        sender: WebExtensionMessageSender,
        sendResponse: (response: unknown) => void,
      ) => boolean | undefined
    >;
  };
  storage?: {
    local?: {
      get?: (
        keys?: string | string[] | Record<string, unknown> | null,
        callback?: (items: Record<string, unknown>) => void,
      ) => unknown;
      set?: (items: Record<string, unknown>, callback?: () => void) => unknown;
      remove?: (keys: string | string[], callback?: () => void) => unknown;
    };
    onChanged?: WebExtensionEvent<
      (changes: Record<string, WebExtensionStorageChange>, areaName: string) => void
    >;
  };
  downloads?: {
    download?: (
      options: WebExtensionDownloadOptions,
      callback?: (downloadId?: number) => void,
    ) => unknown;
    cancel?: (downloadId: number, callback?: () => void) => unknown;
    erase?: (query: { id: number }, callback?: () => void) => unknown;
    onCreated?: WebExtensionEvent<(item: WebExtensionDownloadItem) => void>;
    onChanged?: WebExtensionEvent<(delta: WebExtensionDownloadDelta) => void>;
  };
  tabs?: {
    create?: (
      options: WebExtensionTabCreateOptions,
      callback?: (tab?: WebExtensionTab) => void,
    ) => unknown;
    sendMessage?: (tabId: number, message: unknown) => Promise<unknown>;
    onRemoved?: WebExtensionEvent<(tabId: number) => void>;
  };
  webRequest?: {
    onHeadersReceived?: {
      addListener(
        listener: (details: WebExtensionHeadersDetails) => void,
        filter: { urls: string[] },
        extraInfoSpec?: string[],
      ): void;
    };
  };
}
