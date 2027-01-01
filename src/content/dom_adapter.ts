// content/dom_adapter.ts — manaba 固有の DOM 抽出・フォームデータ構築アダプタ層

import type { ExtensionConfig } from "../types/config.ts";

export interface UploadFormSpec {
  fileFieldName: string;
  uploadActionName: string;
  formAction: string;
}

export interface DeleteControlSpec {
  kind: "submit" | "image" | "link";
  name: string;
  value: string;
  href?: string;
}

export interface SubmitControlSpec {
  name: string;
  value: string;
}

export interface UploadedFileEntry {
  filename: string;
  href: string;
}

export type FormDataExtraField = readonly [string, string | Blob] | readonly [string, Blob, string];

interface DomElementLike extends Element {
  name?: string;
  value?: string;
  type?: string;
  href?: string;
  alt?: string;
  disabled?: boolean;
  checked?: boolean;
  dataset?: DOMStringMap;
}

/**
 * manaba のレポート画面 DOM（締切日時・トークン・添付行・送信ボタン）を抽象化するアダプタ
 */
export class DomAdapter {
  /**
   * HTML 文字列を Document へパースする
   */
  static parseHtml(htmlText: string): Document {
    if (typeof DOMParser !== "function") {
      throw new Error("DOMParser is not available");
    }
    return new DOMParser().parseFromString(String(htmlText || ""), "text/html");
  }

  /**
   * ページ内のレポートテーブルから「受付終了日時」テキストを抽出する
   */
  static extractDeadlineText(doc: Document, config?: ExtensionConfig): string {
    const keywords = config?.manaba?.deadlineHeaderKeywords || ["受付終了日時"];
    const tableSelector = (config?.manaba?.reportTableSelectors || ["table.stdlist"]).join(", ");
    const tables = doc?.querySelectorAll?.(tableSelector) || [];

    for (const table of tables) {
      const rows = table.querySelectorAll?.("tr") || [];
      for (const row of rows) {
        const header = row.querySelector?.("th");
        const cell = row.querySelector?.("td");
        if (!header || !cell) continue;
        const headerText = String(header.textContent || "").trim();
        if (keywords.some((kw) => headerText.includes(kw))) {
          return String(cell.textContent || "").trim();
        }
      }
    }
    return "";
  }

  /**
   * フォーム内の hidden input（SessionValue1 / SessionValue / manaba-form 等）をすべて抽出する
   */
  static extractHiddenFields(scope: Element | Document): Array<[string, string]> {
    const inputs = scope?.querySelectorAll?.('input[type="hidden"][name]') || [];
    const fields: Array<[string, string]> = [];
    for (const rawInput of inputs) {
      const input = rawInput as DomElementLike;
      const name = input.getAttribute?.("name") || input.name;
      if (!name) continue;
      fields.push([name, String(input.value ?? "")]);
    }
    return fields;
  }

  /**
   * アップロードフォームからアップロード実行用のアクション名とファイル入力名を抽出する
   */
  static extractUploadFormSpec(
    form: HTMLFormElement,
    fileInput: HTMLInputElement,
    config?: ExtensionConfig,
  ): UploadFormSpec {
    const fileFieldName = fileInput?.getAttribute?.("name") || fileInput?.name || "RptSubmitFile";
    let uploadActionName = "";

    const onchangeAttr = fileInput?.getAttribute?.("onchange") || "";
    const inlineMatch = onchangeAttr.match(/submit_with_button\s*\([^,]+,\s*['"]([^'"]+)['"]\s*\)/);
    if (inlineMatch?.[1]) {
      uploadActionName = inlineMatch[1];
    }

    if (!uploadActionName) {
      for (const selector of config?.manaba?.uploadSubmitSelectors || []) {
        const btn = form?.querySelector?.(selector) as DomElementLike | null;
        const name = btn?.getAttribute?.("name") || btn?.name;
        if (name) {
          uploadActionName = name;
          break;
        }
      }
    }

    if (!uploadActionName) {
      uploadActionName = "action_ReportStudent_submitdone";
    }

    const formAction = form?.getAttribute?.("action") || form?.action || "";
    return { fileFieldName, uploadActionName, formAction };
  }

  /**
   * 削除ボタン要素からフォーム送信用の削除アクション情報を抽出する
   */
  static extractDeleteSpec(deleteControl: Element | null | undefined): DeleteControlSpec | null {
    if (!deleteControl) return null;
    const ctrl = deleteControl as DomElementLike;
    const tag = String(ctrl.tagName || "").toUpperCase();
    if (tag === "A") {
      const href = ctrl.getAttribute?.("href") || ctrl.href || "";
      return href ? { kind: "link", name: "", value: "", href } : null;
    }
    const type = String(ctrl.getAttribute?.("type") || ctrl.type || "").toLowerCase();
    const name = ctrl.getAttribute?.("name") || ctrl.name || "";
    if (!name) return null;

    if (type === "image") {
      return { kind: "image", name, value: String(ctrl.value || "1") };
    }
    return { kind: "submit", name, value: String(ctrl.value || "1") };
  }

  /**
   * フォーム内から「提出取消(再提出する)」ボタン要素を検出する
   */
  static findCancelSubmitControl(
    scope: Element | Document,
    config: ExtensionConfig = {
      storageKeys: { settings: "", pendingRename: "", hiddenNotices: "" },
      defaults: {},
    },
  ): Element | null {
    const selectors = config?.manaba?.cancelSubmitSelectors || [
      'input[type="submit"][value*="提出取消"]',
      'input[type="submit"][value*="再提出"]',
      'button[name*="cancel" i]',
    ];
    return DomAdapter.#findControlBySelectors(scope, selectors);
  }

  /**
   * フォーム内から「提出」確定ボタン要素を検出する
   */
  static findCommitSubmitControl(
    scope: Element | Document,
    config: ExtensionConfig = {
      storageKeys: { settings: "", pendingRename: "", hiddenNotices: "" },
      defaults: {},
    },
  ): Element | null {
    const selectors = config?.manaba?.commitSubmitSelectors || [
      'input[type="submit"][name*="commitdone" i]',
      'input[type="submit"][value="提出"]',
      'button[name*="commitdone" i]',
    ];
    return DomAdapter.#findControlBySelectors(scope, selectors);
  }

  static #findControlBySelectors(
    scope: Element | Document,
    selectors: readonly string[],
  ): Element | null {
    if (!scope?.querySelector) return null;
    for (const selector of selectors) {
      const el = scope.querySelector(selector);
      if (el) return el;
    }
    return null;
  }

  /**
   * <input type="submit"> / <button> から送信キー・値ペアを抽出する
   */
  static extractSubmitSpec(submitControl: Element | null | undefined): SubmitControlSpec | null {
    if (!submitControl) return null;
    const ctrl = submitControl as DomElementLike;
    const name = ctrl.getAttribute?.("name") || ctrl.name || "";
    if (!name) return null;
    const value = ctrl.getAttribute?.("value") ?? ctrl.value ?? "1";
    return { name, value: String(value) };
  }

  /**
   * アップロード済み添付ファイルのリンク候補かを判定する
   */
  static isCandidateUploadedFileLink(link: Element): boolean {
    const anchor = link as DomElementLike;
    const href = String(anchor.getAttribute?.("href") || "").trim();
    const text = String(anchor.textContent || "").trim();
    if (!href || !text) return false;
    if (href.startsWith("#") || href.toLowerCase().startsWith("javascript:")) {
      return false;
    }
    if (anchor.dataset?.manabaExtAction) return false;
    return true;
  }

  /**
   * 同一行内に存在する削除ボタン/リンク（input[type="image"]・画像アイコン含む）を検出する
   */
  static findDeleteControlInRow(row: Element, keywords: readonly string[]): Element | null {
    const controls = row.querySelectorAll(
      'input[type="submit"], input[type="button"], input[type="image"], button, a[href]',
    );
    for (const rawCtrl of controls) {
      const ctrl = rawCtrl as DomElementLike;
      if (ctrl.dataset?.manabaExtAction) continue;
      const childImg = ctrl.querySelector?.("img");
      const label = [
        ctrl.textContent,
        ctrl.value,
        ctrl.alt,
        ctrl.getAttribute?.("alt"),
        ctrl.getAttribute?.("title"),
        ctrl.getAttribute?.("name"),
        ctrl.getAttribute?.("src"),
        ctrl.getAttribute?.("onclick"),
        childImg?.getAttribute?.("alt"),
        childImg?.getAttribute?.("title"),
        childImg?.getAttribute?.("src"),
      ]
        .filter(Boolean)
        .join(" ")
        .toLowerCase();
      if (keywords.some((kw) => label.includes(kw))) {
        return rawCtrl;
      }
    }
    return null;
  }

  /**
   * 指定ファイル名の行に対応する削除ボタン要素を検出する
   */
  static findDeleteControlForFilename(
    doc: Document,
    filename: string,
    config?: ExtensionConfig,
  ): Element | null {
    const containerSelector = (
      config?.manaba?.uploadedFileListContainerSelectors || [".report-form", "table.layout"]
    ).join(", ");
    const keywords = (config?.manaba?.deleteControlKeywords || ["削除"]).map((k) =>
      k.toLowerCase(),
    );
    const containers = doc?.querySelectorAll?.(containerSelector) || [];
    for (const container of containers) {
      const links = container.querySelectorAll?.("a[href]") || [];
      for (const link of links) {
        if (!DomAdapter.isCandidateUploadedFileLink(link)) continue;
        if (String(link.textContent || "").trim() !== filename) continue;
        const row = link.closest?.("tr, li, p, div") || link.parentElement;
        if (!row) continue;
        const deleteCtrl = DomAdapter.findDeleteControlInRow(row, keywords);
        if (deleteCtrl) return deleteCtrl;
      }
    }
    return null;
  }

  /**
   * フォーム内の hidden/file/submit 以外の入力値（テキスト回答等）を保持用に抽出する
   */
  static extractPreservedNonFileFields(scope: Element | Document): Array<[string, string]> {
    const elements = scope?.querySelectorAll?.("textarea[name], select[name], input[name]") || [];
    const preserved: Array<[string, string]> = [];
    for (const rawEl of elements) {
      const el = rawEl as DomElementLike;
      const tag = String(el.tagName || "").toUpperCase();
      const name = el.getAttribute?.("name") || el.name;
      if (!name || el.disabled) continue;

      if (tag === "INPUT") {
        const type = String(el.getAttribute?.("type") || el.type || "text").toLowerCase();
        if (["hidden", "file", "submit", "image", "button", "reset"].includes(type)) {
          continue;
        }
        if ((type === "checkbox" || type === "radio") && !el.checked) {
          continue;
        }
      }
      preserved.push([name, String(el.value ?? "")]);
    }
    return preserved;
  }

  /**
   * ページ（またはレスポンスHTML）内のアップロード済みファイル名一覧を抽出する
   */
  static extractUploadedFiles(doc: Document, config?: ExtensionConfig): UploadedFileEntry[] {
    const containerSelector = (
      config?.manaba?.uploadedFileListContainerSelectors || [".report-form", "table.layout"]
    ).join(", ");
    const keywords = (config?.manaba?.deleteControlKeywords || ["削除"]).map((k) =>
      k.toLowerCase(),
    );
    const seen = new Set<string>();
    const results: UploadedFileEntry[] = [];

    const containers = doc?.querySelectorAll?.(containerSelector) || [];
    for (const container of containers) {
      const links = container.querySelectorAll?.("a[href]") || [];
      for (const rawLink of links) {
        const link = rawLink as DomElementLike;
        if (!DomAdapter.isCandidateUploadedFileLink(link)) continue;
        const row = link.closest?.("tr, li, p, div") || link.parentElement;
        if (!row) continue;
        const deleteCtrl = DomAdapter.findDeleteControlInRow(row, keywords);
        if (!deleteCtrl) continue;

        const filename = String(link.textContent || "").trim();
        const href = link.getAttribute?.("href") || link.href || "";
        const key = `${href}::${filename}`;
        if (seen.has(key)) continue;
        seen.add(key);
        results.push({ filename, href });
      }
    }
    return results;
  }

  /**
   * hidden 項目と追加フィールドから FormData を構築する
   */
  static buildFormData(
    hiddenFields: ReadonlyArray<readonly [string, string]>,
    extraFields: ReadonlyArray<FormDataExtraField> = [],
  ): FormData {
    const fd = new FormData();
    for (const [name, value] of hiddenFields) {
      fd.append(name, value);
    }
    for (const entry of extraFields) {
      if (entry.length === 3 && entry[2] !== undefined) {
        fd.append(entry[0], entry[1], entry[2]);
      } else {
        fd.append(entry[0], entry[1]);
      }
    }
    return fd;
  }
}
