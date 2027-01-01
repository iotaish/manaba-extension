// shared/filename_utils.ts — ファイル名の正規化・拡張子処理・サニタイズユーティリティ

// Windows / macOS / 一般ファイルシステムで禁止・問題になりやすい文字
// biome-ignore lint/suspicious/noControlCharactersInRegex: ファイル名として禁止された制御文字を置換するため
const FORBIDDEN_FILENAME_CHARS = /[<>:"/\\|?*\u0000-\u001f\u007f]/g;
const WINDOWS_RESERVED_NAMES = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i;
const CONTENT_DISPOSITION_UTF8 = /filename\*\s*=\s*(?:UTF-8''|utf-8'')([^;\r\n]+)/i;
const CONTENT_DISPOSITION_CONT_PART = /filename\*(\d+)\*?\s*=\s*([^;\r\n]+)/gi;
const CONTENT_DISPOSITION_PLAIN = /filename\s*=\s*"?([^";\r\n]+)"?/i;

export interface SplitFilenameResult {
  stem: string;
  ext: string;
}

export interface SanitizeFilenameResult {
  filename: string;
  changed: boolean;
}

/**
 * ファイル名の検証・サニタイズ・拡張子置換を担うユーティリティクラス
 */
export class FilenameUtils {
  /**
   * ファイル名からベース名と拡張子（先頭ドット付き）を分離する
   */
  static splitExtension(filename: string | null | undefined): SplitFilenameResult {
    const clean = String(filename || "").trim();
    const lastDot = clean.lastIndexOf(".");
    if (lastDot <= 0 || lastDot === clean.length - 1) {
      return { stem: clean, ext: "" };
    }
    return {
      stem: clean.slice(0, lastDot),
      ext: clean.slice(lastDot),
    };
  }

  /**
   * Windows / macOS 双方で安全なファイル名へサニタイズする
   */
  static sanitizeFilename(
    rawName: string | null | undefined,
    fallbackExt = "",
  ): SanitizeFilenameResult {
    const trimmed = String(rawName || "").trim();
    if (!trimmed) {
      return { filename: "", changed: false };
    }

    let sanitized = trimmed.replace(FORBIDDEN_FILENAME_CHARS, "_").replace(/[. ]+$/g, "");

    if (!sanitized) {
      return { filename: "", changed: trimmed !== "" };
    }

    const { stem, ext } = FilenameUtils.splitExtension(sanitized);
    if (WINDOWS_RESERVED_NAMES.test(stem)) {
      sanitized = `_${stem}${ext}`;
    }

    // 拡張子が省略された場合、元の拡張子を補完する
    if (!ext && fallbackExt) {
      const normalizedExt = fallbackExt.startsWith(".") ? fallbackExt : `.${fallbackExt}`;
      sanitized = `${sanitized}${normalizedExt}`;
    }

    return {
      filename: sanitized,
      changed: sanitized !== trimmed,
    };
  }

  /**
   * .key ファイル名を .pdf ファイル名に変換する
   */
  static toPdfFilename(filename: string | null | undefined): string {
    const { filename: safe } = FilenameUtils.sanitizeFilename(filename || "presentation.key");
    const base = safe || "presentation.key";
    if (/\.key$/i.test(base)) {
      return base.replace(/\.key$/i, ".pdf");
    }
    if (/\.pdf$/i.test(base)) {
      return base;
    }
    return `${base}.pdf`;
  }

  /**
   * パスや URL 文字列が指定拡張子で終わるか判定する
   */
  static hasExtensionInNameOrUrl(
    value: string | null | undefined,
    extension: string | null | undefined,
  ): boolean {
    const text = String(value || "").trim();
    if (!text) return false;
    const ext = String(extension || "")
      .trim()
      .replace(/^\./, "");
    if (!ext) return false;
    const withoutQuery = text.split(/[?#]/)[0];
    const escaped = ext.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    return new RegExp(`\\.${escaped}$`, "i").test(withoutQuery);
  }

  /**
   * パスや URL 文字列から .key ファイルかどうか判定する
   */
  static isKeyFileNameOrUrl(value: string | null | undefined): boolean {
    return FilenameUtils.hasExtensionInNameOrUrl(value, "key");
  }

  /**
   * パスや URL 文字列から .pdf ファイルかどうか判定する
   */
  static isPdfFileNameOrUrl(value: string | null | undefined): boolean {
    return FilenameUtils.hasExtensionInNameOrUrl(value, "pdf");
  }

  /**
   * Content-Disposition ヘッダ値からファイル名を抽出する（RFC 5987 / RFC 2231 継続形式対応）
   */
  static extractFilenameFromContentDisposition(headerValue: string | null | undefined): string {
    const value = String(headerValue || "");
    if (!value) return "";

    const utf8Match = value.match(CONTENT_DISPOSITION_UTF8);
    if (utf8Match?.[1]) {
      const raw = utf8Match[1].trim().replace(/^"|"$/g, "");
      try {
        return decodeURIComponent(raw);
      } catch {
        return raw;
      }
    }

    // RFC 2231 継続形式 (例: manaba の filename*0*=utf-8''10.%20API.key)
    const parts: Array<{ index: number; raw: string }> = [];
    for (const match of value.matchAll(CONTENT_DISPOSITION_CONT_PART)) {
      parts.push({
        index: Number(match[1]),
        raw: match[2].trim().replace(/^"|"$/g, ""),
      });
    }
    if (parts.length > 0) {
      parts.sort((a, b) => a.index - b.index);
      const joined = parts.map((p) => p.raw.replace(/^(?:UTF-8|utf-8)''/i, "")).join("");
      try {
        return decodeURIComponent(joined);
      } catch {
        return joined;
      }
    }

    const plainMatch = value.match(CONTENT_DISPOSITION_PLAIN);
    if (plainMatch?.[1]) {
      return plainMatch[1].trim();
    }
    return "";
  }

  /**
   * URL パス末尾から推測されるファイル名を取得する
   */
  static extractFilenameFromUrl(urlString: string | null | undefined): string {
    try {
      const parsed = new URL(urlString ?? "");
      const lastSegment = parsed.pathname.split("/").filter(Boolean).pop() || "";
      return decodeURIComponent(lastSegment);
    } catch {
      const clean = String(urlString || "").split(/[?#]/)[0];
      return clean.split("/").pop() || "";
    }
  }
}
