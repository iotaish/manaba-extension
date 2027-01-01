// shared/deadline_guard.ts — 締切ガード (clock offset 補正・フェイルセーフ中止判定)

const DEADLINE_PATTERN = /(\d{4})[-/](\d{1,2})[-/](\d{1,2})\s+(\d{1,2}):(\d{2})(?::(\d{2}))?/;
const DEFAULT_UPLOAD_FIRST_MARGIN_MS = 30_000;
const DEFAULT_DELETE_FALLBACK_MARGIN_MS = 90_000;
const ASSUMED_THROUGHPUT_BYTES_PER_SEC = 256 * 1024;
const BASE_ROUNDTRIP_MS = 3_000;

export type DeadlineGuardMode = "pre_rename" | "upload_first" | "delete_fallback";

export interface DeadlineGuardEvaluateParams {
  mode: DeadlineGuardMode;
  deadlineMs: number | null;
  clockOffsetMs?: number;
  fileSizeBytes?: number;
  localNowMs?: number;
  uploadFirstMarginMs?: number;
  deleteFallbackMarginMs?: number;
}

export interface DeadlineGuardEvaluation {
  allowed: boolean;
  reason: string;
  remainingMs: number | null;
  requiredMs: number;
  isNearDeadline: boolean;
}

/**
 * レポート受付終了日時とサーバー時計補正に基づき、危険な操作を事前遮断するクラス
 */
export class DeadlineGuard {
  /**
   * manaba の「受付終了日時」テキストを UTC エポック ms (JST +09:00 想定またはローカル時刻) に変換する
   */
  static parseDeadlineMs(rawText: string | null | undefined): number | null {
    const text = String(rawText || "").trim();
    if (!text || /未設定|none|not set/i.test(text)) {
      return null;
    }
    const match = text.match(DEADLINE_PATTERN);
    if (!match) {
      return null;
    }
    const year = Number(match[1]);
    const month = Number(match[2]);
    const day = Number(match[3]);
    const hour = Number(match[4]);
    const minute = Number(match[5]);
    const second = match[6] ? Number(match[6]) : 59;

    const date = new Date(year, month - 1, day, hour, minute, second, 0);
    const ms = date.getTime();
    return Number.isFinite(ms) ? ms : null;
  }

  /**
   * HTTP Date ヘッダとローカル時刻から clockOffsetMs (= serverNow - localNow) を計算する
   */
  static computeClockOffsetMs(
    httpDateHeader: string | null | undefined,
    localNowMs = Date.now(),
  ): number | null {
    if (!httpDateHeader) return null;
    const serverMs = Date.parse(httpDateHeader);
    if (!Number.isFinite(serverMs)) return null;
    return serverMs - localNowMs;
  }

  /**
   * ファイルサイズから転送・処理の保守的見積時間 (ms) を算出する
   */
  static estimateTransferMs(fileSizeBytes = 0): number {
    const safeBytes = Math.max(0, Number(fileSizeBytes) || 0);
    const transferSec = safeBytes / ASSUMED_THROUGHPUT_BYTES_PER_SEC;
    return BASE_ROUNDTRIP_MS + Math.ceil(transferSec * 1000);
  }

  /**
   * 補正済み残り時間 (ms) を算出する
   */
  static computeRemainingMs(
    deadlineMs: number | null,
    clockOffsetMs = 0,
    localNowMs = Date.now(),
  ): number | null {
    if (deadlineMs === null || !Number.isFinite(deadlineMs)) {
      return null;
    }
    const correctedNow = localNowMs + (Number(clockOffsetMs) || 0);
    return deadlineMs - correctedNow;
  }

  /**
   * 操作モードに応じた実行可否を判定する
   */
  static evaluate(params: DeadlineGuardEvaluateParams): DeadlineGuardEvaluation {
    const {
      mode,
      deadlineMs,
      clockOffsetMs = 0,
      fileSizeBytes = 0,
      localNowMs = Date.now(),
      uploadFirstMarginMs = DEFAULT_UPLOAD_FIRST_MARGIN_MS,
      deleteFallbackMarginMs = DEFAULT_DELETE_FALLBACK_MARGIN_MS,
    } = params;

    const remainingMs = DeadlineGuard.computeRemainingMs(deadlineMs, clockOffsetMs, localNowMs);
    const transferMs = DeadlineGuard.estimateTransferMs(fileSizeBytes);

    if (mode === "pre_rename") {
      const isNearDeadline = remainingMs !== null && remainingMs < uploadFirstMarginMs + transferMs;
      return {
        allowed: true,
        reason: isNearDeadline ? "near_deadline" : "ok",
        remainingMs,
        requiredMs: 0,
        isNearDeadline,
      };
    }

    if (mode === "delete_fallback") {
      // 締切時刻を取得できない場合はフェイルクローズで危険な削除先行を禁止
      if (remainingMs === null) {
        return {
          allowed: false,
          reason: "deadline_unknown_fail_closed",
          remainingMs: null,
          requiredMs: deleteFallbackMarginMs + transferMs,
          isNearDeadline: false,
        };
      }
      const requiredMs = deleteFallbackMarginMs + transferMs;
      if (remainingMs < requiredMs) {
        return {
          allowed: false,
          reason: "insufficient_margin_for_delete_fallback",
          remainingMs,
          requiredMs,
          isNearDeadline: true,
        };
      }
      return {
        allowed: true,
        reason: "ok",
        remainingMs,
        requiredMs,
        isNearDeadline: false,
      };
    }

    // upload_first モード（締切未設定課題は制限なし、設定済みなら 30秒+転送見積以上を要求）
    const requiredMs = uploadFirstMarginMs + transferMs;
    if (remainingMs !== null && remainingMs < requiredMs) {
      return {
        allowed: false,
        reason: "insufficient_margin_for_upload_first",
        remainingMs,
        requiredMs,
        isNearDeadline: true,
      };
    }

    return {
      allowed: true,
      reason: "ok",
      remainingMs,
      requiredMs,
      isNearDeadline: false,
    };
  }

  /**
   * 残り時間に応じた保守的 fetch タイムアウト (ms) を返す
   */
  static computeFetchTimeoutMs(
    remainingMs: number | null,
    reserveMs = 10_000,
    maxTimeoutMs = 60_000,
  ): number {
    if (remainingMs === null || !Number.isFinite(remainingMs)) {
      return maxTimeoutMs;
    }
    return Math.max(3_000, Math.min(maxTimeoutMs, remainingMs - reserveMs));
  }
}
