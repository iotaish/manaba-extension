// shared/key_converter.ts — .key ファイルの PDF 変換オーケストレータ（ローカル優先・外部エンドポイント補完）

import { IworkPdfRenderer } from "./iwork_pdf_renderer.ts";
import { ZipReader } from "./zip_reader.ts";

const PDF_MAGIC = [0x25, 0x50, 0x44, 0x46, 0x2d]; // %PDF-
const EMBEDDED_PDF_PATHS = ["QuickLook/Preview.pdf", "Preview.pdf"];

export interface KeynoteIworkRendererLike {
  renderKeyToPdf: typeof IworkPdfRenderer.renderKeyToPdf;
}

export type FetchLike = (input: string | URL | Request, init?: RequestInit) => Promise<Response>;

export interface KeynoteConverterOptions {
  fetchImpl?: FetchLike;
  iworkPdfRenderer?: KeynoteIworkRendererLike | null;
}

export interface KeynoteConvertOptions {
  filename?: string;
  converterEndpointUrl?: string;
}

export interface KeynoteConvertResult {
  ok: boolean;
  pdfBytes?: Uint8Array;
  source?: "already-pdf" | "embedded-preview" | "endpoint" | "iwork-renderer";
  pageCount?: number;
  reason?: string;
}

/**
 * Apple Keynote (.key) バイト列を PDF バイト列へ変換するクラス
 */
export class KeynoteConverter {
  fetchImpl: FetchLike | undefined;
  iworkPdfRenderer: KeynoteIworkRendererLike | null;

  constructor(options: KeynoteConverterOptions = {}) {
    this.fetchImpl = options.fetchImpl || globalThis.fetch?.bind(globalThis);
    this.iworkPdfRenderer =
      options.iworkPdfRenderer === undefined ? IworkPdfRenderer : options.iworkPdfRenderer;
  }

  /**
   * バイト列が有効な PDF ヘッダを持つか確認する
   */
  static isValidPdfBytes(bytes: Uint8Array | null | undefined): bytes is Uint8Array {
    if (!(bytes instanceof Uint8Array) || bytes.length < PDF_MAGIC.length) {
      return false;
    }
    return PDF_MAGIC.every((byte, idx) => bytes[idx] === byte);
  }

  /**
   * 外部/ローカル変換サーバー URL の妥当性を検証する（空文字は未設定として許容）
   */
  static isValidEndpointUrl(urlString: string): boolean {
    const trimmed = String(urlString || "").trim();
    if (!trimmed) return true;
    try {
      const parsed = new URL(trimmed);
      return parsed.protocol === "http:" || parsed.protocol === "https:";
    } catch {
      return false;
    }
  }

  /**
   * .key バイト列を PDF へ変換する
   * 1. ローカル ZIP 解析による QuickLook/Preview.pdf 抽出
   * 2. 任意設定の変換サーバー（ローカルまたは Cloudflare 等）
   * 3. 拡張機能内蔵の純 JS .iwa レンダラによるブラウザ内 PDF 化（サーバー不要）
   */
  async convert(
    keyBytes: Uint8Array | ArrayBufferView,
    options: KeynoteConvertOptions = {},
  ): Promise<KeynoteConvertResult> {
    let normalizedBytes: Uint8Array;
    if (keyBytes instanceof Uint8Array) {
      normalizedBytes = keyBytes;
    } else if (ArrayBuffer.isView(keyBytes) && keyBytes.byteLength > 0) {
      normalizedBytes = new Uint8Array(keyBytes.buffer, keyBytes.byteOffset, keyBytes.byteLength);
    } else {
      return { ok: false, reason: "empty_input" };
    }
    if (normalizedBytes.length === 0) {
      return { ok: false, reason: "empty_input" };
    }

    // すでに PDF として取得できている場合はそのまま返す
    if (KeynoteConverter.isValidPdfBytes(normalizedBytes)) {
      return { ok: true, pdfBytes: normalizedBytes, source: "already-pdf" };
    }

    // Stage 1: ローカル ZIP 内の内蔵 Preview.pdf を抽出
    const embeddedResult = await this.#tryExtractEmbeddedPdf(normalizedBytes);
    if (embeddedResult.ok) {
      return embeddedResult;
    }

    // Stage 2: 任意設定されたローカル/Cloudflare 変換サーバーへ送信
    const endpointUrl = String(options.converterEndpointUrl || "").trim();
    const endpointResult =
      endpointUrl && KeynoteConverter.isValidEndpointUrl(endpointUrl)
        ? await this.#tryConvertViaEndpoint(
            normalizedBytes,
            options.filename || "presentation.key",
            endpointUrl,
          )
        : null;
    if (endpointResult?.ok) {
      return endpointResult;
    }

    // Stage 3: 拡張機能内蔵の純 JS .iwa レンダラでブラウザ内 PDF 変換（サーバー不要）
    const iworkResult = await this.#tryRenderIworkPdf(normalizedBytes);
    if (iworkResult.ok) {
      return iworkResult;
    }

    return {
      ok: false,
      reason:
        endpointResult?.reason ||
        (iworkResult.reason && iworkResult.reason !== "iwork_renderer_unavailable"
          ? iworkResult.reason
          : embeddedResult.reason) ||
        "embedded_preview_not_found",
    };
  }

  async #tryRenderIworkPdf(keyBytes: Uint8Array): Promise<KeynoteConvertResult> {
    const renderer = this.iworkPdfRenderer;
    if (!renderer?.renderKeyToPdf) {
      return { ok: false, reason: "iwork_renderer_unavailable" };
    }

    try {
      const rendered = await renderer.renderKeyToPdf(keyBytes);
      if (!rendered?.ok || !KeynoteConverter.isValidPdfBytes(rendered.pdfBytes)) {
        return { ok: false, reason: rendered?.reason || "iwork_render_failed" };
      }
      return {
        ok: true,
        pdfBytes: rendered.pdfBytes,
        source: "iwork-renderer",
        pageCount: rendered.pageCount,
      };
    } catch (err) {
      return {
        ok: false,
        reason: `iwork_render_error:${err instanceof Error ? err.message : String(err)}`,
      };
    }
  }

  async #tryExtractEmbeddedPdf(keyBytes: Uint8Array): Promise<KeynoteConvertResult> {
    let reader: ZipReader;
    try {
      reader = new ZipReader(keyBytes);
    } catch {
      return { ok: false, reason: "invalid_key_archive" };
    }

    for (const candidatePath of EMBEDDED_PDF_PATHS) {
      const extracted = await reader.readEntry(candidatePath);
      if (KeynoteConverter.isValidPdfBytes(extracted)) {
        return {
          ok: true,
          pdfBytes: extracted,
          source: "embedded-preview",
        };
      }
    }

    // サブフォルダ内の Preview.pdf も念のため検索
    const suffixEntry = reader
      .listEntries()
      .find((entry) => /(?:^|\/)preview\.pdf$/i.test(entry.name));
    if (suffixEntry) {
      const extracted = await reader.extractEntry(suffixEntry);
      if (KeynoteConverter.isValidPdfBytes(extracted)) {
        return {
          ok: true,
          pdfBytes: extracted,
          source: "embedded-preview",
        };
      }
    }

    return { ok: false, reason: "embedded_preview_not_found" };
  }

  async #tryConvertViaEndpoint(
    keyBytes: Uint8Array,
    filename: string,
    endpointUrl: string,
  ): Promise<KeynoteConvertResult> {
    if (typeof this.fetchImpl !== "function") {
      return { ok: false, reason: "fetch_unavailable" };
    }

    try {
      const formData = new FormData();
      formData.append(
        "file",
        new Blob([new Uint8Array(keyBytes)], { type: "application/vnd.apple.keynote" }),
        filename,
      );

      const response = await this.fetchImpl(endpointUrl, {
        method: "POST",
        body: formData,
      });
      if (!response.ok) {
        return { ok: false, reason: `endpoint_http_${response.status}` };
      }

      const pdfBytes = new Uint8Array(await response.arrayBuffer());
      if (!KeynoteConverter.isValidPdfBytes(pdfBytes)) {
        return { ok: false, reason: "endpoint_invalid_pdf" };
      }

      return {
        ok: true,
        pdfBytes,
        source: "endpoint",
      };
    } catch (err) {
      return {
        ok: false,
        reason: `endpoint_error:${err instanceof Error ? err.message : String(err)}`,
      };
    }
  }
}
