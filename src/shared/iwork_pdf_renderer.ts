// shared/iwork_pdf_renderer.ts — 純 JS で .key (.iwa) を Canvas 描画しマルチページ PDF を生成するレンダラ

import type { IworkSceneLike, Key2PdfRenderResult } from "../types/globals.d.ts";
import { PdfBuilder, type PdfPageInput } from "./pdf_builder.ts";
import { ZipReader } from "./zip_reader.ts";

const PDF_MAGIC = [0x25, 0x50, 0x44, 0x46, 0x2d];
const MAX_RENDER_WIDTH = 1440;
const JPEG_QUALITY = 0.9;
const FONT_STACK = '"Hiragino Sans", "Yu Gothic", "Meiryo", "Noto Sans JP", system-ui, sans-serif';

type Canvas2DContext = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;
type RenderCanvas = OffscreenCanvas | HTMLCanvasElement;

export interface IworkRenderOptions {
  maxRenderWidth?: number;
  jpegQuality?: number;
}

export interface IworkRenderResult extends Key2PdfRenderResult {
  source?: string;
}

interface IworkPadding {
  top?: number;
  right?: number;
  bottom?: number;
  left?: number;
}

interface IworkTextRun {
  text?: string;
  bold?: boolean;
  italic?: boolean;
  color?: string;
}

interface IworkParagraph {
  runs?: IworkTextRun[];
  bold?: boolean;
  italic?: boolean;
  color?: string;
  bullet?: boolean;
}

interface IworkTextBlock {
  id?: string;
  x?: number;
  y?: number;
  width?: number;
  height?: number;
  zIndex?: number;
  padding?: IworkPadding;
  align?: CanvasTextAlign;
  verticalAlign?: string;
  fontSize?: number;
  lineHeight?: number;
  bold?: boolean;
  italic?: boolean;
  color?: string;
  text?: string;
  paragraphs?: IworkParagraph[];
}

interface IworkChartSeries {
  name?: string;
  values: number[];
}

interface IworkChart {
  type?: string;
  series?: IworkChartSeries[];
  categories?: string[];
}

interface IworkSceneObject {
  id?: string | number;
  kind?: string;
  x?: number;
  y?: number;
  width?: number;
  height?: number;
  zIndex?: number;
  angle?: number;
  text?: string;
  bytes?: Uint8Array;
  mimeType?: string;
  chart?: IworkChart;
  [key: string]: unknown;
}

interface IworkTableCell {
  text?: string;
  header?: boolean;
}

interface IworkTable {
  x?: number;
  y?: number;
  width?: number;
  height?: number;
  rows?: Array<Array<string | IworkTableCell | null | undefined>>;
  columnWidths?: number[];
  rowHeights?: number[];
  headerRows?: number;
  headerColumns?: number;
  fontSize?: number;
  borderColor?: string;
}

interface RenderableImage {
  bytes: Uint8Array;
  mimeType: string;
}

interface DrawLineItem {
  text: string;
  font?: string;
  color?: string;
}

type RenderPageResult = { ok: true; page: PdfPageInput } | { ok: false; reason: string };

/**
 * Apple Keynote (.key) 内の .iwa スライド構造をブラウザ内で直接レンダリングし PDF 化するクラス
 */
export class IworkPdfRenderer {
  /**
   * .key バイト列を解析・描画し、マルチページ PDF バイト列を返す
   */
  static async renderKeyToPdf(
    keyBytes: Uint8Array,
    options: IworkRenderOptions = {},
  ): Promise<IworkRenderResult> {
    const parser = globalThis.ManabaExtIworkParser || globalThis.window?.ManabaExtIworkParser;
    const key2pdfEngine = globalThis.Key2Pdf?.Key2Pdf || globalThis.Key2PdfEngine;

    // key2pdf (git submodule バンドル) が利用可能で、テスト用簡易パーサモックに差し替えられていない場合は優先利用する
    if (key2pdfEngine?.renderKeyToPdf && (!parser || parser.__decodeRaw)) {
      return await key2pdfEngine.renderKeyToPdf(keyBytes, {
        maxRenderWidth: options.maxRenderWidth || 1920,
        jpegQuality: options.jpegQuality || 0.92,
      });
    }

    if (!parser?.parseIworkDocument) {
      return { ok: false, reason: "iwork_parser_unavailable" };
    }

    const buffer = new Uint8Array(keyBytes).buffer;

    let doc: { scenes?: IworkSceneLike[] } | undefined;
    try {
      doc = await parser.parseIworkDocument(buffer, "key");
    } catch (err) {
      return {
        ok: false,
        reason: `iwork_parse_failed:${err instanceof Error ? err.message : String(err)}`,
      };
    }

    const scenes = doc?.scenes || [];
    if (scenes.length === 0) {
      return { ok: false, reason: "no_slides_decoded" };
    }

    const zipReader = IworkPdfRenderer.#tryCreateZipReader(keyBytes);
    const maxRenderWidth = options.maxRenderWidth || MAX_RENDER_WIDTH;
    const jpegQuality = options.jpegQuality || JPEG_QUALITY;
    const pages: PdfPageInput[] = [];

    for (const scene of scenes) {
      const sceneW = Math.max(320, Number(scene.width) || 1280);
      const sceneH = Math.max(240, Number(scene.height) || 720);
      const scale = Math.min(1, maxRenderWidth / sceneW);
      const pixelWidth = Math.max(1, Math.round(sceneW * scale));
      const pixelHeight = Math.max(1, Math.round(sceneH * scale));

      const renderedPage = await IworkPdfRenderer.#renderSceneToJpegPage(
        scene,
        sceneW,
        sceneH,
        scale,
        pixelWidth,
        pixelHeight,
        zipReader,
        jpegQuality,
      );
      if (!renderedPage.ok) {
        return { ok: false, reason: renderedPage.reason };
      }
      pages.push(renderedPage.page);
    }

    const pdfBytes = PdfBuilder.buildFromJpegPages(pages);
    return {
      ok: true,
      pdfBytes,
      pageCount: pages.length,
    };
  }

  static async #renderSceneToJpegPage(
    scene: IworkSceneLike,
    sceneW: number,
    sceneH: number,
    scale: number,
    pixelWidth: number,
    pixelHeight: number,
    zipReader: ZipReader | null,
    jpegQuality: number,
  ): Promise<RenderPageResult> {
    const candidates: Array<() => { canvas: RenderCanvas; ctx: Canvas2DContext | null }> = [];
    if (typeof OffscreenCanvas === "function") {
      candidates.push(() => {
        const canvas = new OffscreenCanvas(pixelWidth, pixelHeight);
        return { canvas, ctx: canvas.getContext("2d") };
      });
    }
    if (typeof document !== "undefined") {
      candidates.push(() => {
        const canvas = document.createElement("canvas");
        canvas.width = pixelWidth;
        canvas.height = pixelHeight;
        return { canvas, ctx: canvas.getContext("2d") };
      });
    }

    if (candidates.length === 0) {
      return { ok: false, reason: "canvas_unavailable" };
    }

    let lastErr: unknown = null;
    for (const makeCanvas of candidates) {
      try {
        const { canvas, ctx } = makeCanvas();
        if (!canvas || !ctx) continue;

        ctx.save();
        ctx.scale(scale, scale);
        await IworkPdfRenderer.#drawScene(ctx, scene, sceneW, sceneH, zipReader);
        ctx.restore();

        const jpegBytes = await IworkPdfRenderer.#encodeCanvasJpeg(canvas, jpegQuality);
        return {
          ok: true,
          page: {
            jpegBytes,
            pixelWidth,
            pixelHeight,
            pageWidthPt: sceneW * 0.5,
            pageHeightPt: sceneH * 0.5,
          },
        };
      } catch (err) {
        lastErr = err;
      }
    }

    return {
      ok: false,
      reason: lastErr
        ? `canvas_render_failed:${lastErr instanceof Error ? lastErr.message : String(lastErr)}`
        : "canvas_unavailable",
    };
  }

  static #tryCreateZipReader(keyBytes: Uint8Array): ZipReader | null {
    try {
      return new ZipReader(keyBytes);
    } catch {
      return null;
    }
  }

  static async #encodeCanvasJpeg(canvas: RenderCanvas, quality: number): Promise<Uint8Array> {
    if ("convertToBlob" in canvas && typeof canvas.convertToBlob === "function") {
      const blob = await canvas.convertToBlob({ type: "image/jpeg", quality });
      return new Uint8Array(await blob.arrayBuffer());
    }
    if ("toBlob" in canvas && typeof canvas.toBlob === "function") {
      const blob = await new Promise<Blob>((resolve, reject) => {
        canvas.toBlob(
          (b) => (b ? resolve(b) : reject(new Error("canvas.toBlob returned null"))),
          "image/jpeg",
          quality,
        );
      });
      return new Uint8Array(await blob.arrayBuffer());
    }
    if ("toDataURL" in canvas && typeof canvas.toDataURL === "function") {
      const dataUrl = canvas.toDataURL("image/jpeg", quality);
      const comma = dataUrl.indexOf(",");
      if (comma >= 0) {
        const bin = atob(dataUrl.slice(comma + 1));
        const bytes = new Uint8Array(bin.length);
        for (let i = 0; i < bin.length; i++) {
          bytes[i] = bin.charCodeAt(i);
        }
        return bytes;
      }
    }
    throw new Error("Canvas JPEG encoding is not supported");
  }

  static async #drawScene(
    ctx: Canvas2DContext,
    scene: IworkSceneLike,
    sceneW: number,
    sceneH: number,
    zipReader: ZipReader | null,
  ): Promise<void> {
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, sceneW, sceneH);

    const rawObjects = Array.isArray(scene.objects) ? (scene.objects as IworkSceneObject[]) : [];
    const rawTables = Array.isArray(scene.tables) ? (scene.tables as IworkTable[]) : [];
    const rawBlocks = Array.isArray(scene.blocks) ? (scene.blocks as IworkTextBlock[]) : [];

    // 図形・画像・グラフ (zIndex 昇順)
    const visualObjects = [...rawObjects]
      .filter((o) => o && o.kind !== "table")
      .sort((a, b) => (a.zIndex ?? 1) - (b.zIndex ?? 1));

    for (const obj of visualObjects) {
      try {
        if (obj.kind === "image") {
          await IworkPdfRenderer.#drawImageObject(ctx, obj, zipReader);
        } else if (obj.kind === "chart") {
          IworkPdfRenderer.#drawChart(ctx, obj);
        } else {
          IworkPdfRenderer.#drawShape(ctx, obj, rawBlocks);
        }
      } catch {
        // 個別オブジェクトの描画エラーでスライド全体を落とさない
      }
    }

    // 表
    for (const table of rawTables) {
      try {
        IworkPdfRenderer.#drawTable(ctx, table);
      } catch {
        // ignore table draw errors
      }
    }

    // テキストブロック
    const blocks = [...rawBlocks].sort((a, b) => (a.zIndex ?? 2) - (b.zIndex ?? 2));
    for (const block of blocks) {
      try {
        IworkPdfRenderer.#drawTextBlock(ctx, block, sceneW, sceneH);
      } catch {
        // ignore text block draw errors
      }
    }
  }

  static #isPdfMagic(bytes: unknown): bytes is Uint8Array {
    if (!(bytes instanceof Uint8Array) || bytes.length < PDF_MAGIC.length) {
      return false;
    }
    return PDF_MAGIC.every((b, idx) => bytes[idx] === b);
  }

  static async #resolveRenderableImageBytes(
    obj: IworkSceneObject | null | undefined,
    zipReader: ZipReader | null,
  ): Promise<RenderableImage | null> {
    if (!(obj?.bytes instanceof Uint8Array) || obj.bytes.length === 0) {
      return null;
    }
    if (!IworkPdfRenderer.#isPdfMagic(obj.bytes)) {
      return { bytes: obj.bytes, mimeType: obj.mimeType || "image/png" };
    }

    // Keynote が貼り付け PDF 画像用に同梱する小サムネイル PNG (pasted-image-small-*.png) を探索
    if (zipReader) {
      const entries = zipReader.listEntries();
      const targetLen = obj.bytes.length;
      const pdfEntry = entries.find(
        (e) => /\.pdf$/i.test(e.name) && e.uncompressedSize === targetLen,
      );
      if (pdfEntry) {
        const match = pdfEntry.name.match(/pasted-image-(\d+)\.pdf$/i);
        if (match?.[1]) {
          const idNum = Number(match[1]);
          const candidates = [
            `Data/pasted-image-small-${idNum + 1}.png`,
            `Data/pasted-image-small-${idNum}.png`,
          ];
          for (const cand of candidates) {
            const pngBytes = await zipReader.readEntry(cand);
            if (pngBytes?.length) {
              return { bytes: pngBytes, mimeType: "image/png" };
            }
          }
        }
      }
    }

    return null;
  }

  static async #drawImageObject(
    ctx: Canvas2DContext,
    obj: IworkSceneObject,
    zipReader: ZipReader | null,
  ): Promise<void> {
    let resolved: RenderableImage | null = null;
    try {
      resolved = await IworkPdfRenderer.#resolveRenderableImageBytes(obj, zipReader);
    } catch {
      resolved = null;
    }
    const x = Number(obj.x) || 0;
    const y = Number(obj.y) || 0;
    const w = Math.abs(Number(obj.width) || 0);
    const h = Math.abs(Number(obj.height) || 0);
    if (w <= 0 || h <= 0) return;

    if (!resolved) {
      // 描画不可（PDF単独等）の場合は枠のみ控えめに描画
      ctx.save();
      ctx.strokeStyle = "#cbd5e1";
      ctx.lineWidth = 1;
      ctx.strokeRect(x, y, w, h);
      ctx.restore();
      return;
    }

    try {
      const blob = new Blob([new Uint8Array(resolved.bytes)], { type: resolved.mimeType });
      const bitmap = await IworkPdfRenderer.#decodeImageBitmap(blob);
      ctx.save();
      if (obj.angle) {
        const cx = x + w / 2;
        const cy = y + h / 2;
        ctx.translate(cx, cy);
        ctx.rotate(IworkPdfRenderer.#toCanvasRadians(obj.angle));
        ctx.drawImage(bitmap, -w / 2, -h / 2, w, h);
      } else {
        ctx.drawImage(bitmap, x, y, w, h);
      }
      ctx.restore();
      if ("close" in bitmap && typeof bitmap.close === "function") {
        bitmap.close();
      }
    } catch {
      // 画像デコード失敗時はスキップ
    }
  }

  static async #decodeImageBitmap(blob: Blob): Promise<ImageBitmap | HTMLImageElement> {
    if (typeof createImageBitmap === "function") {
      return await createImageBitmap(blob);
    }
    if (typeof document !== "undefined") {
      const url = URL.createObjectURL(blob);
      try {
        const img = new Image();
        await new Promise<void>((resolve, reject) => {
          img.onload = () => resolve();
          img.onerror = (err) => reject(err);
          img.src = url;
        });
        return img;
      } finally {
        URL.revokeObjectURL(url);
      }
    }
    throw new Error("Image decoding unavailable");
  }

  static #drawShape(
    ctx: Canvas2DContext,
    obj: IworkSceneObject,
    blocks: IworkTextBlock[] = [],
  ): void {
    const x = Number(obj.x) || 0;
    const y = Number(obj.y) || 0;
    const w = Math.abs(Number(obj.width) || 0);
    const h = Math.abs(Number(obj.height) || 0);
    if (w <= 0 && h <= 0) return;

    ctx.save();
    if (obj.angle) {
      ctx.translate(x + w / 2, y + h / 2);
      ctx.rotate(IworkPdfRenderer.#toCanvasRadians(obj.angle));
      ctx.translate(-(x + w / 2), -(y + h / 2));
    }

    if (w === 0 || h === 0) {
      ctx.strokeStyle = "#64748b";
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(x, y);
      ctx.lineTo(x + w, y + h);
      ctx.stroke();
      ctx.restore();
      return;
    }

    ctx.fillStyle = "rgba(241, 245, 249, 0.7)";
    ctx.strokeStyle = "#94a3b8";
    ctx.lineWidth = 1.5;
    const r = Math.max(0, Math.min(12, w / 4, h / 4));
    ctx.beginPath();
    if (typeof ctx.roundRect === "function") {
      ctx.roundRect(x, y, w, h, r);
    } else {
      ctx.rect(x, y, Math.max(1, w), Math.max(1, h));
    }
    ctx.fill();
    ctx.stroke();

    if (obj.text && !IworkPdfRenderer.#hasMatchingTextBlock(obj, blocks)) {
      ctx.fillStyle = "#1e293b";
      ctx.font = `18px ${FONT_STACK}`;
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText(
        IworkPdfRenderer.#sanitizeText(obj.text),
        x + w / 2,
        y + h / 2,
        Math.max(10, w - 12),
      );
    }
    ctx.restore();
  }

  static #hasMatchingTextBlock(obj: IworkSceneObject, blocks: IworkTextBlock[]): boolean {
    const cleanObjText = IworkPdfRenderer.#sanitizeText(obj.text);
    if (!cleanObjText || !Array.isArray(blocks) || blocks.length === 0) {
      return false;
    }
    const targetId = obj.id != null ? `text-${obj.id}` : null;
    return blocks.some((b) => {
      if (!b) return false;
      if (targetId && b.id === targetId) return true;
      return (
        Math.abs((Number(b.x) || 0) - (Number(obj.x) || 0)) < 2 &&
        Math.abs((Number(b.y) || 0) - (Number(obj.y) || 0)) < 2 &&
        IworkPdfRenderer.#sanitizeText(b.text) === cleanObjText
      );
    });
  }

  static #toCanvasRadians(angleDegrees: number): number {
    // Keynote (iWork) は反時計回りの度数法で角度を保持するため Canvas 用に符号反転しラジアン変換する
    return (-(Number(angleDegrees) || 0) * Math.PI) / 180;
  }

  static #drawChart(ctx: Canvas2DContext, obj: IworkSceneObject): void {
    const chart = obj.chart;
    if (!chart?.series?.length || !chart.categories?.length) return;

    const objX = obj.x ?? 0;
    const objY = obj.y ?? 0;
    const objW = obj.width ?? 0;
    const objH = obj.height ?? 0;

    ctx.save();
    const values = chart.series.flatMap((s) => s.values).filter(Number.isFinite);
    const maxVal = Math.max(25, Math.ceil(Math.max(...values, 0) / 25) * 25);
    const colors = ["#0b9fe8", "#58d52f", "#f5a623", "#9b59b6", "#ef4444", "#14b8a6"];

    ctx.strokeStyle = "#334155";
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(objX, objY + objH);
    ctx.lineTo(objX + objW, objY + objH);
    ctx.stroke();

    const groupW = objW / chart.categories.length;
    const usableW = groupW * 0.8;
    const barW = usableW / chart.series.length;

    if (chart.type === "bar") {
      const seriesList = chart.series;
      chart.categories.forEach((_cat, cIdx) => {
        seriesList.forEach((series, sIdx) => {
          const val = Number(series.values[cIdx] || 0);
          const h = Math.max(0, Math.min(objH, (val / maxVal) * objH));
          ctx.fillStyle = colors[sIdx % colors.length];
          ctx.fillRect(
            objX + cIdx * groupW + (groupW - usableW) / 2 + sIdx * barW,
            objY + objH - h,
            Math.max(2, barW - 2),
            h,
          );
        });
      });
    } else {
      chart.series.forEach((series, sIdx) => {
        ctx.strokeStyle = colors[sIdx % colors.length];
        ctx.lineWidth = 3;
        ctx.beginPath();
        series.values.forEach((val, idx) => {
          const px = objX + idx * groupW + groupW / 2;
          const py = objY + objH - Math.max(0, Math.min(objH, (Number(val || 0) / maxVal) * objH));
          if (idx === 0) ctx.moveTo(px, py);
          else ctx.lineTo(px, py);
        });
        ctx.stroke();
      });
    }
    ctx.restore();
  }

  static #drawTable(ctx: Canvas2DContext, table: IworkTable): void {
    const rows = table.rows || [];
    if (rows.length === 0) return;

    ctx.save();
    const colCount = Math.max(...rows.map((r) => r.length), 1);
    const totalW = table.width || 640;
    const colWidths =
      table.columnWidths?.length === colCount
        ? table.columnWidths
        : Array<number>(colCount).fill(totalW / colCount);
    const defaultRowH = table.height ? table.height / rows.length : 36;
    const rowHeights =
      table.rowHeights?.length === rows.length
        ? table.rowHeights
        : Array<number>(rows.length).fill(defaultRowH);

    const fontSize = table.fontSize || 16;
    ctx.font = `${fontSize}px ${FONT_STACK}`;
    ctx.textBaseline = "middle";

    let curY = table.y ?? 0;
    for (let r = 0; r < rows.length; r++) {
      const rh = rowHeights[r] || defaultRowH;
      let curX = table.x ?? 0;
      for (let c = 0; c < colCount; c++) {
        const cw = colWidths[c] || totalW / colCount;
        const isHeader = r < (table.headerRows || 0) || c < (table.headerColumns || 0);
        ctx.fillStyle = isHeader ? "#e2e8f0" : "#ffffff";
        ctx.fillRect(curX, curY, cw, rh);
        ctx.strokeStyle = table.borderColor || "#94a3b8";
        ctx.lineWidth = 1;
        ctx.strokeRect(curX, curY, cw, rh);

        const rawCell = rows[r]?.[c];
        const cellText = IworkPdfRenderer.#sanitizeText(
          typeof rawCell === "object" && rawCell !== null ? rawCell.text || "" : rawCell || "",
        );
        if (cellText) {
          ctx.fillStyle = "#0f172a";
          ctx.font = `${isHeader ? "700 " : ""}${fontSize}px ${FONT_STACK}`;
          ctx.textAlign = "left";
          ctx.fillText(cellText, curX + 8, curY + rh / 2, Math.max(8, cw - 16));
        }
        curX += cw;
      }
      curY += rh;
    }
    ctx.restore();
  }

  static #resolveLineHeight(rawLineHeight: number | undefined): number {
    // iwork_parser が 0.3 等（行間補正由来の小数値）を返す場合、行重なりを防ぐため 1.25 に正規化する
    const value = Number(rawLineHeight);
    if (!Number.isFinite(value) || value <= 0) return 1.25;
    return value >= 1.0 ? value : 1.25;
  }

  static #resolveReadableTextColor(rawColor: string | undefined): string {
    const color = String(rawColor || "#172033");
    const match = color.match(
      /rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)(?:\s*,\s*([\d.]+))?\s*\)/i,
    );
    if (!match) return color;
    const r = Number(match[1]);
    const g = Number(match[2]);
    const b = Number(match[3]);
    const a = match[4] !== undefined ? Number(match[4]) : 1;
    const luminance = 0.299 * r + 0.587 * g + 0.114 * b;
    if (luminance > 150) {
      const scale = 0.45;
      return `rgba(${Math.round(r * scale)}, ${Math.round(g * scale)}, ${Math.round(
        b * scale,
      )}, ${a})`;
    }
    return color;
  }

  static #drawTextBlock(
    ctx: Canvas2DContext,
    block: IworkTextBlock,
    sceneW = 1920,
    sceneH = 1080,
  ): void {
    const pad = {
      top: block.padding?.top ?? 0,
      right: block.padding?.right ?? 0,
      bottom: block.padding?.bottom ?? 0,
      left: block.padding?.left ?? 0,
    };
    const align: CanvasTextAlign = block.align || "left";
    const blockX = Number(block.x) || 0;
    const blockY = Number(block.y) || 0;
    const rawW = Number(block.width) || 200;
    const rawH = Number(block.height) || 0;
    const isWideFallback = rawW >= sceneW && blockX > 0;
    const isAutoHeightFallback = rawH <= 48;

    let boxW = Math.max(20, rawW - pad.left - pad.right);
    if (isWideFallback) {
      if (align === "left") {
        boxW = Math.max(80, sceneW - blockX - pad.left - pad.right - 4);
      } else if (align === "center") {
        const halfSpan = Math.max(80, Math.min(blockX, sceneW - blockX));
        boxW = Math.min(sceneW - 40, halfSpan * 2);
      } else if (align === "right") {
        boxW = Math.max(80, blockX - 20);
      }
    }

    const baseFontSize = Math.max(10, Number(block.fontSize) || 20);
    const lineHeightPx = baseFontSize * IworkPdfRenderer.#resolveLineHeight(block.lineHeight);

    const paragraphs: IworkParagraph[] = block.paragraphs?.length
      ? block.paragraphs
      : [{ runs: [{ text: block.text || "" }] }];

    const linesToDraw: DrawLineItem[] = [];
    for (const para of paragraphs) {
      const rawText = (para.runs || []).map((r) => r.text || "").join("");
      const clean = IworkPdfRenderer.#sanitizeText(rawText);
      if (!clean && linesToDraw.length > 0) {
        linesToDraw.push({ text: "" });
        continue;
      }
      if (!clean) continue;

      const firstRun = para.runs?.[0] || {};
      const bold = Boolean(firstRun.bold ?? para.bold ?? block.bold);
      const italic = Boolean(firstRun.italic ?? para.italic ?? block.italic);
      const color = IworkPdfRenderer.#resolveReadableTextColor(
        firstRun.color || para.color || block.color || "#172033",
      );
      const bulletPrefix = para.bullet ? "• " : "";
      const font = `${italic ? "italic " : ""}${bold ? "700 " : ""}${baseFontSize}px ${FONT_STACK}`;

      ctx.font = font;
      const wrapped = IworkPdfRenderer.wrapTextLines(ctx, `${bulletPrefix}${clean}`, boxW);
      for (const line of wrapped) {
        linesToDraw.push({ text: line, font, color });
      }
    }

    if (linesToDraw.length === 0) return;

    const totalTextHeight = linesToDraw.length * lineHeightPx;
    let startY = blockY + pad.top;
    if (isAutoHeightFallback && totalTextHeight > rawH) {
      // 自動サイズフォールバック (height<=48) では配置座標を基準に縦位置を決定する
      if (block.verticalAlign === "middle") {
        startY = blockY - totalTextHeight / 2;
      } else if (block.verticalAlign === "bottom") {
        startY = blockY - totalTextHeight;
      }
    } else if (block.verticalAlign === "middle") {
      startY = blockY + Math.max(pad.top, (rawH - totalTextHeight) / 2);
    } else if (block.verticalAlign === "bottom") {
      startY = blockY + Math.max(pad.top, rawH - pad.bottom - totalTextHeight);
    }
    if (isAutoHeightFallback && startY < 4) {
      startY = 4;
    }

    const anchorX =
      isWideFallback && align !== "left"
        ? blockX
        : align === "center"
          ? blockX + pad.left + boxW / 2
          : align === "right"
            ? blockX + pad.left + boxW
            : blockX + pad.left;

    ctx.save();
    ctx.beginPath();
    const clipX = isWideFallback && align !== "left" ? 0 : blockX;
    const clipY = isAutoHeightFallback ? 0 : blockY;
    const clipW = isWideFallback ? sceneW - clipX : rawW || sceneW;
    const clipH = isAutoHeightFallback ? sceneH : rawH || sceneH;
    ctx.rect(clipX, clipY, Math.max(1, clipW), Math.max(1, clipH));
    ctx.clip();

    ctx.textAlign = align;
    ctx.textBaseline = "top";

    for (let i = 0; i < linesToDraw.length; i++) {
      const item = linesToDraw[i];
      if (!item.text || !item.font || !item.color) continue;
      ctx.font = item.font;
      ctx.fillStyle = item.color;
      ctx.fillText(item.text, anchorX, startY + i * lineHeightPx);
    }
    ctx.restore();
  }

  /**
   * 日本語文字・空白を含めて指定幅以内に折り返す
   */
  static wrapTextLines(
    ctx: Pick<Canvas2DContext, "measureText">,
    text: string,
    maxWidth: number,
  ): string[] {
    const hardLines = String(text || "").split(/\r?\n/);
    const output: string[] = [];
    for (const hard of hardLines) {
      if (!hard) {
        output.push("");
        continue;
      }
      let line = "";
      for (const ch of hard) {
        const candidate = line + ch;
        if (line && ctx.measureText(candidate).width > maxWidth) {
          output.push(line);
          line = ch === " " ? "" : ch;
        } else {
          line = candidate;
        }
      }
      if (line) output.push(line);
    }
    return output;
  }

  static #sanitizeText(text: unknown): string {
    return String(text || "")
      .replace(/\uFFFC/g, "")
      .trim();
  }
}
