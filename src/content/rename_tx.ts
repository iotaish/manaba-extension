// content/rename_tx.ts — データ消失ゼロを軸とした疑似トランザクション型リネーム制御層

import { DeadlineGuard, type DeadlineGuardMode } from "../shared/deadline_guard.ts";
import type { ExtensionConfig } from "../types/config.ts";
import { type DeleteControlSpec, DomAdapter, type FormDataExtraField } from "./dom_adapter.ts";

export type RenameFetchLike = (
  input: string | URL | Request,
  init?: RequestInit,
) => Promise<Response>;

export interface RenameTransactionOptions {
  fetchImpl?: RenameFetchLike;
  confirmFallback?: (oldName: string, newName: string) => Promise<boolean> | boolean;
  confirmSubmittedRename?: (oldName: string, newName: string) => Promise<boolean> | boolean;
  triggerBackupDownload?: (blob: Blob, filename: string) => void;
  reloadPage?: () => void;
}

export interface PostRenameContext {
  doc: Document;
  form: HTMLFormElement;
  fileInput: HTMLInputElement;
  fileUrl: string;
  oldFilename: string;
  newFilename: string;
  deleteControl: Element;
  baseUrl?: string;
}

export interface SubmittedRenameContext {
  doc: Document;
  form: HTMLFormElement;
  fileUrl: string;
  oldFilename: string;
  newFilename: string;
  cancelControl: Element;
  baseUrl?: string;
}

export interface RenameTransactionResult {
  ok: boolean;
  mode?: string;
  partialDraft?: boolean;
  backedUp?: boolean;
  reason?: string;
  remainingMs?: number | null;
}

function getDeadlineGuardUiText(config: ExtensionConfig, key: string): string {
  const map = config.ui?.deadlineGuard;
  return map && typeof map[key] === "string" ? map[key] : "";
}

/**
 * 締切ガード・先出しアップロード・検証後削除・緊急バックアップ退避を担うトランザクションエンジン
 */
export class RenameTransaction {
  config: ExtensionConfig;
  fetchImpl: RenameFetchLike | undefined;
  confirmFallback: (oldName: string, newName: string) => Promise<boolean> | boolean;
  confirmSubmittedRename: (oldName: string, newName: string) => Promise<boolean> | boolean;
  triggerBackupDownload: (blob: Blob, filename: string) => void;
  reloadPage: () => void;
  clockOffsetMs: number;

  constructor(config: ExtensionConfig, options: RenameTransactionOptions = {}) {
    this.config = config;
    this.fetchImpl = options.fetchImpl || globalThis.fetch?.bind(globalThis);
    this.confirmFallback =
      options.confirmFallback ||
      ((oldName, newName) => {
        const tpl = getDeadlineGuardUiText(this.config, "confirmDeleteFallback");
        const msg = tpl.replace("{oldFilename}", oldName).replace("{newFilename}", newName);
        return typeof globalThis.confirm === "function" ? globalThis.confirm(msg) : false;
      });
    this.confirmSubmittedRename =
      options.confirmSubmittedRename ||
      ((oldName, newName) => {
        const tpl = getDeadlineGuardUiText(this.config, "confirmSubmittedRenameResubmit");
        const msg = tpl.replace("{oldFilename}", oldName).replace("{newFilename}", newName);
        return typeof globalThis.confirm === "function" ? globalThis.confirm(msg) : false;
      });
    this.triggerBackupDownload =
      options.triggerBackupDownload ||
      ((blob, filename) => RenameTransaction.defaultBackupDownload(blob, filename));
    this.reloadPage = options.reloadPage || (() => globalThis.location?.reload?.());
    this.clockOffsetMs = 0;
  }

  /**
   * 事後リネーム（アップロード済みファイルのリネーム）をトランザクション実行する
   */
  async executePostRename(ctx: PostRenameContext): Promise<RenameTransactionResult> {
    const deadlineText = DomAdapter.extractDeadlineText(ctx.doc, this.config);
    const deadlineMs = DeadlineGuard.parseDeadlineMs(deadlineText);
    const baseUrl = ctx.baseUrl || globalThis.location?.href || "https://cit.manaba.jp/";

    const { fileFieldName, uploadActionName, formAction } = DomAdapter.extractUploadFormSpec(
      ctx.form,
      ctx.fileInput,
      this.config,
    );
    const postUrl = new URL(formAction || baseUrl, baseUrl).href;
    const deleteSpec = DomAdapter.extractDeleteSpec(ctx.deleteControl);
    if (!deleteSpec) {
      return { ok: false, reason: "delete_control_not_supported" };
    }

    // 1. 実行前プリフライト判定 (upload_first)
    const preflight = this.#evaluateDeadline("upload_first", deadlineMs, 0);
    if (!preflight.allowed) {
      return {
        ok: false,
        reason: preflight.reason,
        remainingMs: preflight.remainingMs,
      };
    }

    // 2. 元ファイルをメモリ上へ完全保持（失敗時は即中断）
    const fetchTimeout = DeadlineGuard.computeFetchTimeoutMs(preflight.remainingMs);
    const downloadRes = await this.#fetchWithTimeout(
      ctx.fileUrl,
      { credentials: "same-origin" },
      fetchTimeout,
    );
    this.#updateClockOffset(downloadRes);
    if (!downloadRes.ok) {
      return { ok: false, reason: `fetch_old_http_${downloadRes.status}` };
    }
    const originalBlob = await downloadRes.blob();
    if (!originalBlob || originalBlob.size === 0) {
      return { ok: false, reason: "fetch_old_empty_blob" };
    }

    // サイズ判明後の再チェック
    const sizeCheck = this.#evaluateDeadline("upload_first", deadlineMs, originalBlob.size);
    if (!sizeCheck.allowed) {
      return {
        ok: false,
        reason: sizeCheck.reason,
        remainingMs: sizeCheck.remainingMs,
      };
    }

    const initialHiddenFields = DomAdapter.extractHiddenFields(ctx.form);
    const renamedFile = new File([originalBlob], ctx.newFilename, {
      type: originalBlob.type || "application/octet-stream",
    });

    // 3. 新ファイル名で先にアップロード（旧ファイルは無傷のまま）
    const uploadTimeout = DeadlineGuard.computeFetchTimeoutMs(sizeCheck.remainingMs);
    const uploadFormData = DomAdapter.buildFormData(initialHiddenFields, [
      [fileFieldName, renamedFile, ctx.newFilename],
      [uploadActionName, "1"],
    ]);

    const uploadRes = await this.#fetchWithTimeout(
      postUrl,
      { method: "POST", body: uploadFormData, credentials: "same-origin" },
      uploadTimeout,
    );
    this.#updateClockOffset(uploadRes);
    if (!uploadRes.ok) {
      return { ok: false, reason: `upload_new_http_${uploadRes.status}` };
    }

    const uploadHtml = await uploadRes.text();
    const afterUploadDoc = DomAdapter.parseHtml(uploadHtml);
    const uploadedList = DomAdapter.extractUploadedFiles(afterUploadDoc, this.config);
    const newFileVerified = uploadedList.some((item) => item.filename === ctx.newFilename);

    // 4. 新ファイル名が添付一覧で確認できた場合のみ、最新トークンで旧ファイルを削除
    if (newFileVerified) {
      const beforeDeleteGuard = this.#evaluateDeadline("upload_first", deadlineMs, 0);
      if (!beforeDeleteGuard.allowed) {
        // 新ファイルは既にアップロード済みのため旧ファイルは消さずに中断（データ消失ゼロ）
        return {
          ok: false,
          reason: "deadline_margin_exceeded_before_delete",
          remainingMs: beforeDeleteGuard.remainingMs,
        };
      }

      const freshHiddenFields = DomAdapter.extractHiddenFields(
        afterUploadDoc.querySelector("form[enctype]") || afterUploadDoc,
      );
      const delResult = await this.#sendDeleteRequest(
        postUrl,
        baseUrl,
        freshHiddenFields.length > 0 ? freshHiddenFields : initialHiddenFields,
        deleteSpec,
        fileFieldName,
        DeadlineGuard.computeFetchTimeoutMs(beforeDeleteGuard.remainingMs),
      );
      if (!delResult.ok) {
        return { ok: false, reason: "delete_old_failed_after_upload" };
      }

      this.reloadPage();
      return { ok: true, mode: "upload_first" };
    }

    // 5. 上限1ファイル等で先出しアップロードが受理されなかった場合のみ削除先行フォールバック
    const fallbackGuard = this.#evaluateDeadline("delete_fallback", deadlineMs, originalBlob.size);
    if (!fallbackGuard.allowed) {
      return {
        ok: false,
        reason: fallbackGuard.reason,
        remainingMs: fallbackGuard.remainingMs,
      };
    }

    const confirmed = await this.confirmFallback(ctx.oldFilename, ctx.newFilename);
    if (!confirmed) {
      return { ok: false, reason: "fallback_cancelled_by_user" };
    }

    // 削除直前の再判定
    const lastCheck = this.#evaluateDeadline("delete_fallback", deadlineMs, originalBlob.size);
    if (!lastCheck.allowed) {
      return {
        ok: false,
        reason: lastCheck.reason,
        remainingMs: lastCheck.remainingMs,
      };
    }

    const fallbackHidden = DomAdapter.extractHiddenFields(
      afterUploadDoc.querySelector("form[enctype]") || afterUploadDoc,
    );
    const delResult = await this.#sendDeleteRequest(
      postUrl,
      baseUrl,
      fallbackHidden.length > 0 ? fallbackHidden : initialHiddenFields,
      deleteSpec,
      fileFieldName,
      DeadlineGuard.computeFetchTimeoutMs(lastCheck.remainingMs),
    );
    if (!delResult.ok) {
      return { ok: false, reason: "fallback_delete_failed" };
    }

    // 削除後の再アップロード（失敗時は即座に backup_download 発動）
    try {
      const reuploadTimeout = DeadlineGuard.computeFetchTimeoutMs(
        DeadlineGuard.computeRemainingMs(deadlineMs, this.clockOffsetMs),
      );
      const reuploadRes = await this.#fetchWithTimeout(
        postUrl,
        { method: "POST", body: uploadFormData, credentials: "same-origin" },
        reuploadTimeout,
      );
      if (!reuploadRes.ok) {
        throw new Error(`HTTP ${reuploadRes.status}`);
      }
      const reuploadDoc = DomAdapter.parseHtml(await reuploadRes.text());
      const reuploaded = DomAdapter.extractUploadedFiles(reuploadDoc, this.config);
      if (!reuploaded.some((item) => item.filename === ctx.newFilename)) {
        throw new Error("new_file_not_verified_after_reupload");
      }
      this.reloadPage();
      return { ok: true, mode: "delete_fallback" };
    } catch (err) {
      this.triggerBackupDownload(originalBlob, ctx.oldFilename);
      return {
        ok: false,
        backedUp: true,
        reason: `fallback_reupload_failed:${err instanceof Error ? err.message : String(err)}`,
      };
    }
  }

  /**
   * 提出済み画面から「提出取消 -> 元Blob取得済み状態でのリネーム -> 自動再提出」を安全実行する
   */
  async executeSubmittedRename(ctx: SubmittedRenameContext): Promise<RenameTransactionResult> {
    const cancelSpec = DomAdapter.extractSubmitSpec(ctx.cancelControl);
    if (!cancelSpec) {
      return { ok: false, reason: "cancel_submit_not_supported" };
    }

    const deadlineText = DomAdapter.extractDeadlineText(ctx.doc, this.config);
    const deadlineMs = DeadlineGuard.parseDeadlineMs(deadlineText);
    const baseUrl = ctx.baseUrl || globalThis.location?.href || "https://cit.manaba.jp/";
    const submittedAction = ctx.form?.getAttribute?.("action") || ctx.form?.action || baseUrl;
    const submittedPostUrl = new URL(submittedAction || baseUrl, baseUrl).href;

    // 1. 提出取消を伴うため厳格なマージン (delete_fallback) を事前判定
    const preflight = this.#evaluateDeadline("delete_fallback", deadlineMs, 0);
    if (!preflight.allowed) {
      return { ok: false, reason: preflight.reason, remainingMs: preflight.remainingMs };
    }

    // 2. 提出取消より前に元ファイルを Blob 確保（失敗時は提出済み状態のまま即中止）
    const downloadRes = await this.#fetchWithTimeout(
      ctx.fileUrl,
      { credentials: "same-origin" },
      DeadlineGuard.computeFetchTimeoutMs(preflight.remainingMs),
    );
    this.#updateClockOffset(downloadRes);
    if (!downloadRes.ok) {
      return { ok: false, reason: `fetch_old_http_${downloadRes.status}` };
    }
    const originalBlob = await downloadRes.blob();
    if (!originalBlob || originalBlob.size === 0) {
      return { ok: false, reason: "fetch_old_empty_blob" };
    }

    const sizeCheck = this.#evaluateDeadline("delete_fallback", deadlineMs, originalBlob.size);
    if (!sizeCheck.allowed) {
      return { ok: false, reason: sizeCheck.reason, remainingMs: sizeCheck.remainingMs };
    }

    const confirmed = await this.confirmSubmittedRename(ctx.oldFilename, ctx.newFilename);
    if (!confirmed) {
      return { ok: false, reason: "submitted_rename_cancelled_by_user" };
    }

    // 提出取消直前の締切再判定
    const cancelCheck = this.#evaluateDeadline("delete_fallback", deadlineMs, originalBlob.size);
    if (!cancelCheck.allowed) {
      return { ok: false, reason: cancelCheck.reason, remainingMs: cancelCheck.remainingMs };
    }

    // 3. 提出取消(再提出する) POST 送信 -> 下書き編集画面を取得
    const cancelFd = DomAdapter.buildFormData(DomAdapter.extractHiddenFields(ctx.form), [
      ...DomAdapter.extractPreservedNonFileFields(ctx.form),
      [cancelSpec.name, cancelSpec.value],
    ]);
    const cancelRes = await this.#fetchWithTimeout(
      submittedPostUrl,
      { method: "POST", body: cancelFd, credentials: "same-origin" },
      DeadlineGuard.computeFetchTimeoutMs(cancelCheck.remainingMs),
    );
    this.#updateClockOffset(cancelRes);
    if (!cancelRes.ok) {
      return { ok: false, reason: `cancel_submit_http_${cancelRes.status}` };
    }

    const fileInputSelector = this.config.manaba?.fileInputSelector || 'input[type="file"]';
    const draftDoc = DomAdapter.parseHtml(await cancelRes.text());
    const draftForm = (draftDoc.querySelector?.("form[enctype]") ||
      draftDoc.querySelector?.('form[method="POST" i]') ||
      draftDoc.querySelector?.("form")) as HTMLFormElement | null;
    const draftFileInput = draftForm?.querySelector?.(fileInputSelector) as HTMLInputElement | null;
    const draftDeleteCtrl = DomAdapter.findDeleteControlForFilename(
      draftDoc,
      ctx.oldFilename,
      this.config,
    );
    const commitControl = DomAdapter.findCommitSubmitControl(draftForm || draftDoc, this.config);
    const commitSpec = DomAdapter.extractSubmitSpec(commitControl);

    if (!draftForm || !draftFileInput || !commitSpec) {
      const stillSubmitted = Boolean(
        DomAdapter.findCancelSubmitControl(draftForm || draftDoc, this.config),
      );
      if (stillSubmitted) {
        return { ok: false, reason: "submitted_cancel_failed" };
      }
      this.triggerBackupDownload(originalBlob, ctx.oldFilename);
      return { ok: false, backedUp: true, reason: "submitted_draft_form_not_found" };
    }

    const deleteSpec = DomAdapter.extractDeleteSpec(draftDeleteCtrl);
    if (!deleteSpec) {
      this.triggerBackupDownload(originalBlob, ctx.oldFilename);
      return { ok: false, backedUp: true, reason: "delete_control_not_supported" };
    }

    const { fileFieldName, uploadActionName, formAction } = DomAdapter.extractUploadFormSpec(
      draftForm,
      draftFileInput,
      this.config,
    );
    const draftPostUrl = new URL(formAction || submittedPostUrl, baseUrl).href;
    const draftHidden = DomAdapter.extractHiddenFields(draftForm);
    const draftPreserved = DomAdapter.extractPreservedNonFileFields(draftForm);
    const renamedFile = new File([originalBlob], ctx.newFilename, {
      type: originalBlob.type || "application/octet-stream",
    });

    // 4. 新ファイル名アップロード -> 検証 -> 旧ファイル削除
    const uploadTimeout = DeadlineGuard.computeFetchTimeoutMs(
      DeadlineGuard.computeRemainingMs(deadlineMs, this.clockOffsetMs),
    );
    const uploadFormData = DomAdapter.buildFormData(draftHidden, [
      ...draftPreserved,
      [fileFieldName, renamedFile, ctx.newFilename],
      [uploadActionName, "1"],
    ]);
    const uploadRes = await this.#fetchWithTimeout(
      draftPostUrl,
      { method: "POST", body: uploadFormData, credentials: "same-origin" },
      uploadTimeout,
    );
    this.#updateClockOffset(uploadRes);
    if (!uploadRes.ok) {
      this.triggerBackupDownload(originalBlob, ctx.oldFilename);
      return { ok: false, backedUp: true, reason: `upload_new_http_${uploadRes.status}` };
    }

    const afterUploadHtml = await uploadRes.text();
    const afterUploadDoc = DomAdapter.parseHtml(afterUploadHtml);
    const uploadedList = DomAdapter.extractUploadedFiles(afterUploadDoc, this.config);
    const newFileVerified = uploadedList.some((item) => item.filename === ctx.newFilename);

    let finalDraftDoc: Document;
    if (newFileVerified) {
      const afterUploadForm = afterUploadDoc.querySelector?.("form[enctype]") || afterUploadDoc;
      const freshHidden = DomAdapter.extractHiddenFields(afterUploadForm);
      const delResult = await this.#sendDeleteRequest(
        draftPostUrl,
        baseUrl,
        freshHidden.length > 0 ? freshHidden : draftHidden,
        deleteSpec,
        fileFieldName,
        DeadlineGuard.computeFetchTimeoutMs(
          DeadlineGuard.computeRemainingMs(deadlineMs, this.clockOffsetMs),
        ),
      );
      if (!delResult.ok) {
        this.triggerBackupDownload(originalBlob, ctx.oldFilename);
        return {
          ok: false,
          backedUp: true,
          partialDraft: true,
          reason: "delete_old_failed_after_upload",
        };
      }
      finalDraftDoc = DomAdapter.parseHtml(delResult.html);
    } else {
      // 先出し不可時のみ削除先行フォールバック後に再アップロード
      const delResult = await this.#sendDeleteRequest(
        draftPostUrl,
        baseUrl,
        draftHidden,
        deleteSpec,
        fileFieldName,
        DeadlineGuard.computeFetchTimeoutMs(
          DeadlineGuard.computeRemainingMs(deadlineMs, this.clockOffsetMs),
        ),
      );
      if (!delResult.ok) {
        this.triggerBackupDownload(originalBlob, ctx.oldFilename);
        return { ok: false, backedUp: true, reason: "fallback_delete_failed" };
      }
      const afterDelDoc = DomAdapter.parseHtml(delResult.html);
      const afterDelForm = afterDelDoc.querySelector?.("form[enctype]") || afterDelDoc;
      const reuploadHidden = DomAdapter.extractHiddenFields(afterDelForm);
      const reuploadPreserved = DomAdapter.extractPreservedNonFileFields(afterDelForm);
      const reuploadFd = DomAdapter.buildFormData(
        reuploadHidden.length > 0 ? reuploadHidden : draftHidden,
        [
          ...reuploadPreserved,
          [fileFieldName, renamedFile, ctx.newFilename],
          [uploadActionName, "1"],
        ],
      );
      const reuploadRes = await this.#fetchWithTimeout(
        draftPostUrl,
        { method: "POST", body: reuploadFd, credentials: "same-origin" },
        DeadlineGuard.computeFetchTimeoutMs(
          DeadlineGuard.computeRemainingMs(deadlineMs, this.clockOffsetMs),
        ),
      );
      this.#updateClockOffset(reuploadRes);
      if (!reuploadRes.ok) {
        this.triggerBackupDownload(originalBlob, ctx.oldFilename);
        return {
          ok: false,
          backedUp: true,
          reason: `fallback_reupload_http_${reuploadRes.status}`,
        };
      }
      finalDraftDoc = DomAdapter.parseHtml(await reuploadRes.text());
      const reuploaded = DomAdapter.extractUploadedFiles(finalDraftDoc, this.config);
      if (!reuploaded.some((item) => item.filename === ctx.newFilename)) {
        this.triggerBackupDownload(originalBlob, ctx.oldFilename);
        return { ok: false, backedUp: true, reason: "new_file_not_verified_after_reupload" };
      }
    }

    // 5. リネーム完了状態の下書きフォームから自動再提出（「提出」）
    const readyForm =
      finalDraftDoc.querySelector?.("form[enctype]") ||
      finalDraftDoc.querySelector?.('form[method="POST" i]') ||
      finalDraftDoc;
    const readyCommitSpec =
      DomAdapter.extractSubmitSpec(DomAdapter.findCommitSubmitControl(readyForm, this.config)) ||
      commitSpec;
    const commitHidden = DomAdapter.extractHiddenFields(readyForm);
    const commitFd = DomAdapter.buildFormData(
      commitHidden.length > 0 ? commitHidden : draftHidden,
      [
        ...DomAdapter.extractPreservedNonFileFields(readyForm),
        [readyCommitSpec.name, readyCommitSpec.value || "提出"],
      ],
    );

    const commitRes = await this.#fetchWithTimeout(
      draftPostUrl,
      { method: "POST", body: commitFd, credentials: "same-origin" },
      DeadlineGuard.computeFetchTimeoutMs(
        DeadlineGuard.computeRemainingMs(deadlineMs, this.clockOffsetMs),
      ),
    );
    this.#updateClockOffset(commitRes);
    if (!commitRes.ok) {
      this.triggerBackupDownload(originalBlob, ctx.oldFilename);
      return {
        ok: false,
        backedUp: true,
        partialDraft: true,
        reason: `submitted_resubmit_http_${commitRes.status}`,
      };
    }

    const resubmitDoc = DomAdapter.parseHtml(await commitRes.text());
    const stillHasCommit = Boolean(DomAdapter.findCommitSubmitControl(resubmitDoc, this.config));
    const cancelReappeared = Boolean(DomAdapter.findCancelSubmitControl(resubmitDoc, this.config));
    if (stillHasCommit && !cancelReappeared) {
      this.triggerBackupDownload(originalBlob, ctx.oldFilename);
      return {
        ok: false,
        backedUp: true,
        partialDraft: true,
        reason: "submitted_resubmit_not_verified",
      };
    }

    this.reloadPage();
    return { ok: true, mode: "submitted_resubmit" };
  }

  async #sendDeleteRequest(
    postUrl: string,
    baseUrl: string,
    hiddenFields: ReadonlyArray<readonly [string, string]>,
    deleteSpec: DeleteControlSpec,
    fileFieldName: string,
    timeoutMs: number,
  ): Promise<{ ok: boolean; html: string }> {
    if (deleteSpec.kind === "link" && deleteSpec.href) {
      const url = new URL(deleteSpec.href, baseUrl).href;
      const res = await this.#fetchWithTimeout(
        url,
        { method: "GET", credentials: "same-origin" },
        timeoutMs,
      );
      this.#updateClockOffset(res);
      const html = res.ok ? await res.text() : "";
      return { ok: res.ok, html };
    }

    const extra: FormDataExtraField[] = [];
    if (fileFieldName) {
      extra.push([fileFieldName, new File([], ""), ""]);
    }
    if (deleteSpec.kind === "image") {
      // HTML <input type="image"> 送信仕様に合わせ .x/.y のみを送る
      extra.push([`${deleteSpec.name}.x`, "1"]);
      extra.push([`${deleteSpec.name}.y`, "1"]);
    } else {
      extra.push([deleteSpec.name, deleteSpec.value || "1"]);
    }

    const fd = DomAdapter.buildFormData(hiddenFields, extra);
    const res = await this.#fetchWithTimeout(
      postUrl,
      { method: "POST", body: fd, credentials: "same-origin" },
      timeoutMs,
    );
    this.#updateClockOffset(res);
    if (!res.ok) return { ok: false, html: "" };

    const delHtml = await res.text();
    if (deleteSpec.name && delHtml.includes(deleteSpec.name)) {
      return { ok: false, html: delHtml };
    }
    return { ok: true, html: delHtml };
  }

  #evaluateDeadline(mode: DeadlineGuardMode, deadlineMs: number | null, fileSizeBytes: number) {
    return DeadlineGuard.evaluate({
      mode,
      deadlineMs,
      clockOffsetMs: this.clockOffsetMs,
      fileSizeBytes,
      uploadFirstMarginMs: this.config?.deadlineGuard?.uploadFirstMarginMs,
      deleteFallbackMarginMs: this.config?.deadlineGuard?.deleteFallbackMarginMs,
    });
  }

  #updateClockOffset(response: Response): void {
    const dateHeader = response?.headers?.get?.("date");
    const offset = DeadlineGuard.computeClockOffsetMs(dateHeader);
    if (offset !== null) {
      this.clockOffsetMs = offset;
    }
  }

  async #fetchWithTimeout(url: string, init: RequestInit, timeoutMs: number): Promise<Response> {
    if (typeof this.fetchImpl !== "function") {
      throw new Error("fetch is not available");
    }
    const hasSignalTimeout =
      typeof AbortSignal !== "undefined" && typeof AbortSignal.timeout === "function";
    const signal = hasSignalTimeout ? AbortSignal.timeout(timeoutMs) : undefined;
    return await this.fetchImpl(url, signal ? { ...init, signal } : init);
  }

  static defaultBackupDownload(blob: Blob, filename: string): void {
    if (typeof document === "undefined" || typeof URL?.createObjectURL !== "function") {
      return;
    }
    const blobUrl = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = blobUrl;
    a.download = filename;
    document.body?.appendChild(a);
    a.click();
    a.remove();
    globalThis.setTimeout(() => URL.revokeObjectURL(blobUrl), 10_000);
  }
}
