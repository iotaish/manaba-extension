export type BackgroundRequestMessage =
  | {
      type: "MARK_BYPASS_DOWNLOAD";
      url?: string;
    }
  | {
      type: "CONVERT_KEY_URL";
      url?: string;
      filename?: string;
      save?: boolean;
      converterEndpointUrl?: string;
    }
  | {
      type: "CONVERT_KEY_BYTES";
      keyBase64?: string;
      filename?: string;
      converterEndpointUrl?: string;
    }
  | {
      type: "DOWNLOAD_FILE";
      url?: string;
      filename?: string;
    }
  | {
      type: "DOWNLOAD_BYTES";
      filename?: string;
      mimeType?: string;
      contentType?: string;
      bytesBase64?: string;
    }
  | {
      type: "OPEN_BACKGROUND_TAB";
      url?: string;
    }
  | {
      type: "OPEN_CONVERTED_PDF_TAB";
      filename?: string;
      pdfBase64?: string;
      active?: boolean;
    }
  | {
      type: "OPEN_PREVIEW_HTML_TAB";
      filename?: string;
      html?: string;
      active?: boolean;
    }
  | {
      type: "FETCH_MANABA_HTML";
      url?: string;
    }
  | {
      type: "FETCH_MANABA_BYTES";
      url?: string;
    }
  | {
      type: string;
      [key: string]: unknown;
    };

export interface BackgroundResponse {
  ok: boolean;
  error?: string;
  reason?: string;
  filename?: string;
  source?: string;
  pageCount?: number;
  pdfBase64?: string;
  tabId?: number;
  html?: string;
  bytesBase64?: string;
  contentType?: string;
  [key: string]: unknown;
}

export interface KeyConvertStatusMessage {
  type: "KEY_CONVERT_STATUS";
  ok: boolean;
  filename?: string;
  source?: string;
  reason?: string;
}
