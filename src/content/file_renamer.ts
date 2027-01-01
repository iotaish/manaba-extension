// content/file_renamer.ts — manaba 提出ファイル（アップロード前・アップロード済み一覧）のリネーム UI と実行制御

import { FilenameUtils } from "../shared/filename_utils.ts";
import type { ExtensionConfig, UserSettings } from "../types/config.ts";
import { DomAdapter } from "./dom_adapter.ts";
import {
  type RenameFetchLike,
  RenameTransaction,
  type RenameTransactionResult,
} from "./rename_tx.ts";
import type { PromptRenameOptions, PromptRenameResult, ToastTone } from "./ui_manager.ts";

export interface FileRenamerUiLike {
  createRenameButton(label?: string, title?: string): HTMLButtonElement;
  promptRename?(
    filenames: string[],
    options?: PromptRenameOptions,
  ): Promise<PromptRenameResult | null>;
  confirmAction?(title: string, message: string, confirmLabel?: string): Promise<boolean>;
  showToast(message: string, tone?: ToastTone, durationMs?: number): void;
  showFormattedToast(
    templateText: string | undefined,
    vars?: Record<string, string | number>,
    tone?: ToastTone,
  ): void;
}

export interface ManabaFileRenamerOptions {
  documentRef?: Document;
  locationRef?: Location;
  fetchImpl?: RenameFetchLike;
}

function getUiString(config: ExtensionConfig, key: string, fallback = ""): string {
  const value = config.ui?.[key];
  return typeof value === "string" ? value : fallback;
}

function getDeadlineGuardString(config: ExtensionConfig, key: string, fallback = ""): string {
  const value = config.ui?.deadlineGuard?.[key];
  return typeof value === "string" ? value : fallback;
}

/**
 * pre_rename（ファイル選択時の名前差し替え）と post_rename（トランザクション型リネーム）を提供するクラス
 */
export class ManabaFileRenamer {
  config: ExtensionConfig;
  ui: FileRenamerUiLike;
  doc: Document;
  loc: Location;
  fetchImpl: RenameFetchLike | undefined;
  enabled: boolean;
  observer: MutationObserver | null;
  scanTimer: ReturnType<typeof globalThis.setTimeout> | null;
  updatingInputs: WeakSet<HTMLInputElement>;
  boundFileInputs: WeakMap<HTMLInputElement, HTMLButtonElement>;
  tx: RenameTransaction;

  constructor(
    config: ExtensionConfig,
    uiManager: FileRenamerUiLike,
    options: ManabaFileRenamerOptions = {},
  ) {
    this.config = config;
    this.ui = uiManager;
    this.doc = options.documentRef || globalThis.document;
    this.loc = options.locationRef || globalThis.location;
    this.fetchImpl = options.fetchImpl || globalThis.fetch?.bind(globalThis);
    this.enabled = true;
    this.observer = null;
    this.scanTimer = null;
    this.updatingInputs = new WeakSet();
    this.boundFileInputs = new WeakMap();
    this.tx = new RenameTransaction(config, {
      fetchImpl: this.fetchImpl,
      confirmFallback: (oldName, newName) => {
        const tpl = getDeadlineGuardString(this.config, "confirmDeleteFallback");
        const msg = tpl.replace("{oldFilename}", oldName).replace("{newFilename}", newName);
        return this.ui.confirmAction
          ? this.ui.confirmAction(getUiString(this.config, "dialogTitle"), msg)
          : false;
      },
      confirmSubmittedRename: (oldName, newName) => {
        const tpl = getDeadlineGuardString(this.config, "confirmSubmittedRenameResubmit");
        const msg = tpl.replace("{oldFilename}", oldName).replace("{newFilename}", newName);
        return this.ui.confirmAction
          ? this.ui.confirmAction(getUiString(this.config, "dialogTitle"), msg)
          : false;
      },
    });
  }

  init(settings: Partial<UserSettings>): void {
    this.enabled = Boolean(settings.renameFeatureEnabled);
    if (!this.enabled) return;

    this.scan();

    if (typeof MutationObserver === "function" && this.doc?.body) {
      this.observer = new MutationObserver((mutations) => {
        if (!this.enabled) return;
        const hasExternalMutation = mutations.some(
          (m) =>
            ManabaFileRenamer.#isExternalNodeList(m.addedNodes) ||
            ManabaFileRenamer.#isExternalNodeList(m.removedNodes),
        );
        if (!hasExternalMutation) return;
        this.#scheduleScan();
      });
      this.observer.observe(this.doc.body, {
        childList: true,
        subtree: true,
      });
    }
  }

  static #isExternalNodeList(nodeList: NodeList | null | undefined): boolean {
    if (!nodeList || nodeList.length === 0) return false;
    for (const node of nodeList) {
      if (node?.nodeType !== 1) continue;
      const el = node as HTMLElement;
      if (
        !el.dataset?.manabaExtAction &&
        !el.dataset?.manabaExtDialog &&
        !el.hasAttribute?.("data-manaba-ext-toast-region") &&
        !el.matches?.(".manaba-ext-toast")
      ) {
        return true;
      }
    }
    return false;
  }

  #scheduleScan(): void {
    if (this.scanTimer !== null) return;
    this.scanTimer = globalThis.setTimeout(() => {
      this.scanTimer = null;
      if (this.enabled) {
        this.scan();
      }
    }, 120);
  }

  updateSettings(settings: Partial<UserSettings>): void {
    this.enabled = Boolean(settings.renameFeatureEnabled);
    if (this.enabled) {
      this.scan();
    } else {
      this.removeInjectedButtons();
    }
  }

  destroy(): void {
    if (this.scanTimer !== null) {
      globalThis.clearTimeout(this.scanTimer);
      this.scanTimer = null;
    }
    this.observer?.disconnect();
    this.observer = null;
    this.removeInjectedButtons();
  }

  removeInjectedButtons(): void {
    for (const el of this.doc?.querySelectorAll('[data-manaba-ext-action="rename"]') || []) {
      el.remove();
    }
    for (const el of this.doc?.querySelectorAll<HTMLElement>("[data-manaba-ext-bound]") || []) {
      delete el.dataset.manabaExtBound;
    }
  }

  scan(): void {
    if (!this.enabled || !this.doc) return;
    this.#bindPreUploadInputs();
    this.#bindUploadedFileRows();
    // 自ら挿入したボタンによる MutationObserver 再発火を抑止
    this.observer?.takeRecords?.();
  }

  #bindPreUploadInputs(): void {
    const fileInputSelector = this.config.manaba?.fileInputSelector || 'input[type="file"]';
    const inputs = this.doc.querySelectorAll<HTMLInputElement>(fileInputSelector);
    for (const input of inputs) {
      if (input.dataset.manabaExtBound === "true") {
        this.#syncInputButtonState(input);
        continue;
      }

      input.dataset.manabaExtBound = "true";
      const isAutoSubmit = ManabaFileRenamer.hasAutoSubmitOnChange(input);
      const btn = isAutoSubmit
        ? this.ui.createRenameButton(
            getUiString(this.config, "preRenamePickButtonLabel"),
            getUiString(this.config, "preRenamePickButtonTitle"),
          )
        : this.ui.createRenameButton();
      btn.dataset.manabaExtRole = "pre-upload";
      this.boundFileInputs.set(input, btn);

      const anchor = ManabaFileRenamer.findAnchorForFileInput(input);
      anchor.insertAdjacentElement("afterend", btn);
      this.#syncInputButtonState(input);

      input.addEventListener("change", () => {
        if (this.updatingInputs.has(input)) return;
        this.#syncInputButtonState(input);
      });

      btn.addEventListener("click", () => {
        this.#handlePreUploadAction(input, isAutoSubmit).catch((err) => {
          this.ui.showFormattedToast(
            getUiString(this.config, "renameFailedNotice"),
            { reason: err instanceof Error ? err.message : String(err) },
            "error",
          );
        });
      });
    }
  }

  static hasAutoSubmitOnChange(input: Element | null | undefined): boolean {
    return /submit/i.test(input?.getAttribute?.("onchange") || "");
  }

  /**
   * <input type="file"> が .dropzone / <label> やカスタムボタン内に隠されている場合、その外側を挿入基準として返す
   */
  static findAnchorForFileInput(input: HTMLInputElement): Element {
    const dropzone = input.closest?.(".dropzone");
    if (dropzone) {
      return dropzone;
    }

    const label = input.closest?.("label");
    if (label) {
      return label;
    }

    const style =
      typeof globalThis.getComputedStyle === "function"
        ? globalThis.getComputedStyle(input)
        : input.style;
    const isHiddenOrOverlay =
      style?.display === "none" ||
      style?.visibility === "hidden" ||
      style?.opacity === "0" ||
      style?.position === "absolute";

    const parent = input.parentElement;
    if (
      isHiddenOrOverlay &&
      parent &&
      !["FORM", "BODY", "HTML", "TD", "TR"].includes(parent.tagName) &&
      parent.querySelectorAll?.('input[type="file"]').length === 1
    ) {
      return parent;
    }

    return input;
  }

  #syncInputButtonState(input: HTMLInputElement): void {
    const btn = this.boundFileInputs.get(input);
    if (!btn) return;
    const hasFiles = Boolean(input.files && input.files.length > 0);
    const isAutoSubmit = ManabaFileRenamer.hasAutoSubmitOnChange(input);

    if (isAutoSubmit && !hasFiles) {
      // manaba 2.98 の即時送信型 input では未選択時も「名前を指定して追加」として常時利用可能にする
      ManabaFileRenamer.applyButtonVisual(btn, {
        disabled: false,
        state: "ready",
        label: getUiString(this.config, "preRenamePickButtonLabel"),
        title: getUiString(this.config, "preRenamePickButtonTitle"),
      });
      return;
    }

    ManabaFileRenamer.applyButtonVisual(btn, {
      disabled: !hasFiles,
      state: hasFiles ? "ready" : "empty",
      label: getUiString(this.config, "renameButtonLabel"),
      title: hasFiles
        ? getUiString(this.config, "renameButtonTitle")
        : `${getUiString(this.config, "renameButtonTitle")}（${getUiString(this.config, "noFileSelectedLabel")}）`,
    });
  }

  /**
   * DOM ミューテーションループを防ぐため、変更があったプロパティのみを更新する
   */
  static applyButtonVisual(
    btn: HTMLButtonElement,
    next: { disabled: boolean; state: string; label: string; title: string },
  ): void {
    if (btn.disabled !== next.disabled) {
      btn.disabled = next.disabled;
    }
    if (btn.dataset.state !== next.state) {
      btn.dataset.state = next.state;
    }
    if (btn.textContent !== next.label) {
      btn.textContent = next.label;
    }
    if (btn.title !== next.title) {
      btn.title = next.title;
    }
  }

  async #handlePreUploadAction(input: HTMLInputElement, isAutoSubmit: boolean): Promise<void> {
    if (input.files && input.files.length > 0) {
      await this.#renameExistingInputFiles(input);
      return;
    }
    if (!isAutoSubmit) return;

    const pickedFile = await this.#pickFileWithoutSubmitting(input.accept);
    if (!pickedFile) return;

    const result = await this.ui.promptRename?.([pickedFile.name]);
    if (!result) return;

    const renamedFile = new File([pickedFile], result.newFilename, {
      type: pickedFile.type,
      lastModified: pickedFile.lastModified,
    });

    const dt = new DataTransfer();
    dt.items.add(renamedFile);
    input.files = dt.files;
    input.dispatchEvent(new Event("change", { bubbles: true }));
  }

  #pickFileWithoutSubmitting(accept = ""): Promise<File | null> {
    return new Promise((resolve) => {
      const picker = this.doc.createElement("input");
      picker.type = "file";
      if (accept) picker.accept = accept;

      let settled = false;
      const done = (file: File | null) => {
        if (settled) return;
        settled = true;
        picker.remove();
        resolve(file || null);
      };

      picker.addEventListener("change", () => {
        done(picker.files?.[0] || null);
      });
      picker.addEventListener("cancel", () => done(null));
      picker.click();
    });
  }

  async #renameExistingInputFiles(input: HTMLInputElement): Promise<void> {
    if (!input.files || input.files.length === 0) return;
    const filenames = Array.from(input.files, (file) => file.name);
    const result = await this.ui.promptRename?.(filenames);
    if (!result) return;

    const updated = ManabaFileRenamer.replaceInputFileAtIndex(
      input,
      result.index,
      result.newFilename,
    );
    if (!updated) return;

    this.updatingInputs.add(input);
    try {
      input.dispatchEvent(new Event("change", { bubbles: true }));
    } finally {
      this.updatingInputs.delete(input);
    }

    this.#syncInputButtonState(input);
    if (result.sanitizedChanged) {
      this.ui.showToast(getUiString(this.config, "dialogInvalidCharsNotice"), "warning");
    }
    this.ui.showFormattedToast(
      getUiString(this.config, "renameCompletedNotice"),
      { filename: result.newFilename },
      "info",
    );
  }

  /**
   * input[type="file"] の指定インデックスの File オブジェクトをリネーム済み File に差し替える
   */
  static replaceInputFileAtIndex(
    input: HTMLInputElement,
    targetIndex: number,
    newFilename: string,
  ): boolean {
    if (!input?.files || targetIndex < 0 || targetIndex >= input.files.length) {
      return false;
    }
    if (typeof DataTransfer !== "function" || typeof File !== "function") {
      return false;
    }

    const dt = new DataTransfer();
    for (let i = 0; i < input.files.length; i++) {
      const file = input.files[i];
      if (i === targetIndex) {
        const renamed = new File([file], newFilename, {
          type: file.type,
          lastModified: file.lastModified,
        });
        dt.items.add(renamed);
      } else {
        dt.items.add(file);
      }
    }
    input.files = dt.files;
    return true;
  }

  #bindUploadedFileRows(): void {
    const containerSelector = (
      this.config.manaba?.uploadedFileListContainerSelectors || [".report-form", "table.layout"]
    ).join(", ");
    const containers = this.doc.querySelectorAll(containerSelector);
    const keywords = (this.config.manaba?.deleteControlKeywords || ["削除"]).map((kw) =>
      kw.toLowerCase(),
    );

    for (const container of containers) {
      const links = container.querySelectorAll<HTMLAnchorElement>("a[href]");
      for (const link of links) {
        if (link.dataset.manabaExtBound === "true") continue;
        if (!ManabaFileRenamer.isCandidateUploadedFileLink(link)) continue;

        const row = link.closest("tr, li, p, div") || link.parentElement;
        if (!row) continue;

        const deleteControl = ManabaFileRenamer.findDeleteControlInRow(row, keywords);
        if (deleteControl) {
          link.dataset.manabaExtBound = "true";
          const btn = this.ui.createRenameButton();
          btn.dataset.manabaExtRole = "uploaded";

          const deleteAnchor = deleteControl.closest?.("span") || deleteControl;
          deleteAnchor.insertAdjacentElement("beforebegin", btn);

          btn.addEventListener("click", () => {
            this.#handleUploadedFileRename(link, deleteControl, btn).catch((err) => {
              this.ui.showFormattedToast(
                getUiString(this.config, "renameFailedNotice"),
                { reason: err instanceof Error ? err.message : String(err) },
                "error",
              );
            });
          });
          continue;
        }

        // 提出済み画面（「提出取消(再提出する)」ボタン有り）の添付ファイル行にも対応
        const form = (row.closest?.("form") || link.closest?.("form")) as HTMLFormElement | null;
        const cancelControl =
          form && !link.closest?.(".upload, .buttons, .infomsg")
            ? DomAdapter.findCancelSubmitControl(form, this.config)
            : null;
        if (!form || !cancelControl) continue;

        link.dataset.manabaExtBound = "true";
        const btn = this.ui.createRenameButton();
        btn.dataset.manabaExtRole = "submitted";

        const previewControl = row.querySelector?.(
          'input[type="image"][src*="preview" i], input[type="image"][onclick*="preview" i]',
        );
        const anchor = previewControl || link;
        anchor.insertAdjacentElement("afterend", btn);

        btn.addEventListener("click", () => {
          this.#handleSubmittedFileRename(link, form, cancelControl, btn).catch((err) => {
            this.ui.showFormattedToast(
              getUiString(this.config, "renameFailedNotice"),
              { reason: err instanceof Error ? err.message : String(err) },
              "error",
            );
          });
        });
      }
    }
  }

  /**
   * アップロード済み添付ファイルのリンク候補かを判定する（DomAdapter へ委譲）
   */
  static isCandidateUploadedFileLink(link: Element): boolean {
    return DomAdapter.isCandidateUploadedFileLink(link);
  }

  /**
   * 同一行内に存在する削除ボタン/リンクを検出する（DomAdapter へ委譲）
   */
  static findDeleteControlInRow(row: Element, keywords: readonly string[]): Element | null {
    return DomAdapter.findDeleteControlInRow(row, keywords);
  }

  async #handleUploadedFileRename(
    fileLink: HTMLAnchorElement,
    deleteControl: Element,
    button: HTMLButtonElement,
  ): Promise<void> {
    const fileInputSelector = this.config.manaba?.fileInputSelector || 'input[type="file"]';
    const form = (fileLink.closest("form") ||
      this.doc.querySelector("form[enctype]")) as HTMLFormElement | null;
    const fileInput = (form?.querySelector(fileInputSelector) ||
      this.doc.querySelector(fileInputSelector)) as HTMLInputElement | null;

    if (!form || !fileInput) {
      this.ui.showToast(getUiString(this.config, "readOnlyNotice"), "warning");
      return;
    }

    const oldFilename =
      String(fileLink.textContent || "").trim() ||
      FilenameUtils.extractFilenameFromUrl(fileLink.href) ||
      "file";

    const result = await this.ui.promptRename?.([oldFilename]);
    if (!result) return;

    if (result.newFilename === oldFilename) {
      this.ui.showToast(getDeadlineGuardString(this.config, "sameNameNotice"), "info");
      return;
    }

    button.disabled = true;
    button.dataset.state = "empty";
    this.ui.showToast(getUiString(this.config, "renameInProgressNotice"), "info");

    try {
      const txResult = await this.tx.executePostRename({
        doc: this.doc,
        form,
        fileInput,
        fileUrl: fileLink.href,
        oldFilename,
        newFilename: result.newFilename,
        deleteControl,
        baseUrl: this.loc?.href,
      });

      if (txResult.ok) {
        this.ui.showFormattedToast(
          getUiString(this.config, "renameCompletedNotice"),
          { filename: result.newFilename },
          "info",
        );
        return;
      }

      this.#reportTxFailure(txResult, oldFilename);
    } finally {
      button.disabled = false;
      button.dataset.state = "ready";
    }
  }

  async #handleSubmittedFileRename(
    fileLink: HTMLAnchorElement,
    form: HTMLFormElement,
    cancelControl: Element,
    button: HTMLButtonElement,
  ): Promise<void> {
    if (!form || !cancelControl) {
      this.ui.showToast(getUiString(this.config, "readOnlyNotice"), "warning");
      return;
    }

    const oldFilename =
      String(fileLink.textContent || "").trim() ||
      FilenameUtils.extractFilenameFromUrl(fileLink.href) ||
      "file";

    const result = await this.ui.promptRename?.([oldFilename]);
    if (!result) return;

    if (result.newFilename === oldFilename) {
      this.ui.showToast(getDeadlineGuardString(this.config, "sameNameNotice"), "info");
      return;
    }

    button.disabled = true;
    button.dataset.state = "empty";
    this.ui.showToast(
      getUiString(this.config, "submittedRenameInProgressNotice") ||
        getUiString(this.config, "renameInProgressNotice"),
      "info",
    );

    try {
      const txResult = await this.tx.executeSubmittedRename({
        doc: this.doc,
        form,
        fileUrl: fileLink.href,
        oldFilename,
        newFilename: result.newFilename,
        cancelControl,
        baseUrl: this.loc?.href,
      });

      if (txResult.ok) {
        this.ui.showFormattedToast(
          getUiString(this.config, "submittedRenameCompletedNotice") ||
            getUiString(this.config, "renameCompletedNotice"),
          { filename: result.newFilename },
          "info",
        );
        return;
      }

      if (txResult.partialDraft) {
        this.ui.showToast(getUiString(this.config, "submittedRenamePartialDraftNotice"), "error");
        return;
      }

      if (txResult.reason === "submitted_cancel_failed") {
        this.ui.showToast(getUiString(this.config, "submittedCancelFailedNotice"), "warning");
        return;
      }

      this.#reportTxFailure(txResult, oldFilename);
    } finally {
      button.disabled = false;
      button.dataset.state = "ready";
    }
  }

  #reportTxFailure(txResult: RenameTransactionResult, oldFilename: string): void {
    const seconds =
      txResult.remainingMs != null ? Math.max(0, Math.floor(txResult.remainingMs / 1000)) : 0;

    if (txResult.backedUp) {
      this.ui.showFormattedToast(
        getDeadlineGuardString(this.config, "backupSavedNotice"),
        { filename: oldFilename },
        "error",
      );
      return;
    }

    switch (txResult.reason) {
      case "insufficient_margin_for_upload_first":
        this.ui.showFormattedToast(
          getDeadlineGuardString(this.config, "insufficientMarginUploadFirst"),
          { seconds },
          "warning",
        );
        break;
      case "insufficient_margin_for_delete_fallback":
        this.ui.showFormattedToast(
          getDeadlineGuardString(this.config, "insufficientMarginFallback"),
          { seconds },
          "warning",
        );
        break;
      case "deadline_unknown_fail_closed":
        this.ui.showToast(
          getDeadlineGuardString(this.config, "deadlineUnknownFallback"),
          "warning",
        );
        break;
      case "fallback_cancelled_by_user":
      case "submitted_rename_cancelled_by_user":
        break;
      default:
        this.ui.showFormattedToast(
          getUiString(this.config, "renameFailedNotice"),
          { reason: txResult.reason || "unknown" },
          "error",
        );
        break;
    }
  }
}
