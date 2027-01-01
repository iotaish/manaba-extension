export type DownloadOpenMode = "background-tab" | "silent" | "default";
export type PreviewOpenMode = "tab" | "popup";
export type ThemeMode = "light" | "dark" | "system";
export type ResolvedTheme = "light" | "dark";

export interface UserSettings {
  renameFeatureEnabled: boolean;
  alwaysConvertKeyToPdf: boolean;
  keepOriginalKeyOnFail: boolean;
  multiPreviewEnabled: boolean;
  previewOpenMode: PreviewOpenMode;
  pdfPreviewEnabled: boolean;
  downloadOpenMode: DownloadOpenMode;
  noticeHideEnabled: boolean;
  threadBulkReadEnabled: boolean;
  newsBulkReadEnabled: boolean;
  converterEndpointUrl: string;
  homeDeadlineWidgetEnabled: boolean;
  homeStatusDirectLinkEnabled: boolean;
  homeTimetableEnhancementEnabled: boolean;
  homeUnreadSummaryEnabled: boolean;
  reportDraftAutoSaveEnabled: boolean;
  reportCharCountEnabled: boolean;
  reportDropRenameEnabled: boolean;
  contentNavEnabled: boolean;
  bulkMaterialDownloadEnabled: boolean;
  textPreviewEnabled: boolean;
  autoLinkUrlsEnabled: boolean;
  themeMode: ThemeMode;
  textPreviewTheme?: ResolvedTheme;
  [key: string]: unknown;
}

export interface DeadlineGuardConfig {
  uploadFirstMarginMs: number;
  deleteFallbackMarginMs: number;
}

export interface StorageKeysConfig {
  settings: string;
  pendingRename: string;
  hiddenNotices: string;
  homeUiState?: string;
  reportDrafts?: string;
  renamePresets?: string;
  themeCache?: string;
  [key: string]: string | undefined;
}

export interface ManabaSelectorsConfig {
  hostPattern: string;
  fileInputSelector: string;
  deadlineHeaderKeywords: string[];
  reportTableSelectors: string[];
  uploadSubmitSelectors: string[];
  cancelSubmitSelectors: string[];
  commitSubmitSelectors: string[];
  uploadedFileListContainerSelectors: string[];
  deleteControlKeywords: string[];
  downloadLinkSelectors: string[];
  keyFileExtension: string;
  pdfFileExtension: string;
}

export interface UiTextConfig {
  [key: string]: string | Record<string, string> | undefined;
  validation?: Record<string, string>;
  deadlineGuard?: Record<string, string>;
  homeDirectLinkLabels?: Record<string, string>;
}

export interface PopupConfig {
  title: string;
  savedStatus: string;
  invalidUrlStatus: string;
  clearedStatus: string;
  endpointConfiguredLabel: string;
  endpointUnconfiguredLabel: string;
  modeHints?: Record<string, Record<string, string>>;
}

export interface ExtensionConfig {
  defaults: Partial<UserSettings>;
  deadlineGuard?: Partial<DeadlineGuardConfig>;
  pendingRenameTtlMs?: number;
  storageKeys: StorageKeysConfig;
  manaba?: Partial<ManabaSelectorsConfig>;
  ui?: UiTextConfig;
  popup?: Partial<PopupConfig>;
}

export interface ExtensionManifest {
  manifest_version: number;
  name: string;
  description?: string;
  version: string;
  browser_specific_settings?: {
    gecko?: {
      id?: string;
      strict_min_version?: string;
      update_url?: string;
      data_collection_permissions?: {
        required?: string[];
      };
    };
    [key: string]: unknown;
  };
  background?: {
    scripts?: string[];
    service_worker?: string;
    [key: string]: unknown;
  };
  content_scripts?: Array<{
    matches: string[];
    run_at?: string;
    css?: string[];
    js?: string[];
  }>;
  permissions?: string[];
  host_permissions?: string[];
  [key: string]: unknown;
}
