import type { RawWebExtensionApi } from "./webextension.ts";

export interface IworkSceneLike {
  width?: number;
  height?: number;
  [key: string]: unknown;
}

export interface IworkParsedDocumentLike {
  scenes?: IworkSceneLike[];
  [key: string]: unknown;
}

export interface ManabaExtIworkParserLike {
  __decodeRaw?: (data: unknown, options?: Record<string, unknown>) => Promise<unknown>;
  parseIworkDocument?: (buffer: ArrayBuffer, format: string) => Promise<IworkParsedDocumentLike>;
}

export interface Key2PdfRenderResult {
  ok: boolean;
  pdfBytes?: Uint8Array;
  pageCount?: number;
  reason?: string;
}

export interface Key2PdfEngineLike {
  renderKeyToPdf?: (
    keyBytes: Uint8Array,
    options?: { maxRenderWidth?: number; jpegQuality?: number },
  ) => Promise<Key2PdfRenderResult>;
}

declare global {
  var browser: RawWebExtensionApi | undefined;
  var chrome: RawWebExtensionApi | undefined;
  var Key2Pdf: { Key2Pdf?: Key2PdfEngineLike } | undefined;
  var Key2PdfEngine: Key2PdfEngineLike | undefined;
  var ManabaExtIworkParser: ManabaExtIworkParserLike | undefined;
  var __MANABA_EXT_TEST__: boolean | undefined;

  interface Window {
    ManabaExtIworkParser?: ManabaExtIworkParserLike;
  }
}
