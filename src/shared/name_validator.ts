// shared/name_validator.ts — 送信前ファイル名バリデータ（拡張子変更・空白・禁止文字・文字化けリスク警告）

import { FilenameUtils } from "./filename_utils.ts";

const FULLWIDTH_OR_NON_ASCII_RISK = /[\u3000\uff01-\uff5e]/;
// biome-ignore lint/suspicious/noControlCharactersInRegex: ファイル名に含まれる制御文字を検知するため
const CONTROL_OR_SURROGATE = /[\u0000-\u001f\u007f]/;

export interface NameValidationMessages {
  emptyError?: string;
  forbiddenCharsWarning?: string;
  extensionChangedWarning?: string;
  whitespaceWarning?: string;
  fullwidthWarning?: string;
  [key: string]: string | undefined;
}

export interface NameValidationResult {
  valid: boolean;
  sanitized: string;
  errors: string[];
  warnings: string[];
  changed: boolean;
}

/**
 * 提出ファイル名の妥当性検証・サニタイズ・注意喚起メッセージ生成を担うクラス
 */
export class NameValidator {
  /**
   * ファイル名を検証し、エラー・警告リストとサニタイズ結果を返す
   * @param messagesConfig - config.ui.validation の文言辞書
   */
  static validate(
    rawInput: string | null | undefined,
    originalFilename: string | null | undefined,
    messagesConfig: NameValidationMessages = {},
  ): NameValidationResult {
    const raw = String(rawInput ?? "");
    const trimmed = raw.trim();
    const errors: string[] = [];
    const warnings: string[] = [];

    if (!trimmed) {
      if (messagesConfig.emptyError) {
        errors.push(messagesConfig.emptyError);
      }
      return {
        valid: false,
        sanitized: "",
        errors,
        warnings,
        changed: false,
      };
    }

    const { ext: originalExt } = FilenameUtils.splitExtension(originalFilename || "");
    const { filename: sanitized, changed } = FilenameUtils.sanitizeFilename(trimmed, originalExt);

    if (!sanitized) {
      if (messagesConfig.emptyError) {
        errors.push(messagesConfig.emptyError);
      }
      return {
        valid: false,
        sanitized: "",
        errors,
        warnings,
        changed: true,
      };
    }

    if (changed || CONTROL_OR_SURROGATE.test(raw)) {
      if (messagesConfig.forbiddenCharsWarning) {
        warnings.push(messagesConfig.forbiddenCharsWarning);
      }
    }

    const { ext: newExt } = FilenameUtils.splitExtension(sanitized);
    if (originalExt && newExt.toLowerCase() !== originalExt.toLowerCase()) {
      if (messagesConfig.extensionChangedWarning) {
        warnings.push(
          messagesConfig.extensionChangedWarning
            .replace("{oldExt}", originalExt)
            .replace("{newExt}", newExt || "(なし)"),
        );
      }
    }

    if (/\s/.test(sanitized) && messagesConfig.whitespaceWarning) {
      warnings.push(messagesConfig.whitespaceWarning);
    }

    if (FULLWIDTH_OR_NON_ASCII_RISK.test(sanitized) && messagesConfig.fullwidthWarning) {
      warnings.push(messagesConfig.fullwidthWarning);
    }

    return {
      valid: errors.length === 0,
      sanitized,
      errors,
      warnings,
      changed,
    };
  }
}
