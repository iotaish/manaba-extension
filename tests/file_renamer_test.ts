import { test } from "bun:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { ManabaFileRenamer } from "../src/content/file_renamer.ts";
import type { ExtensionConfig } from "../src/types/config.ts";

test("ManabaFileRenamer.replaceInputFileAtIndex: 選択中の File をリネーム済み File に差し替える", () => {
  class MockDataTransfer {
    private _files: File[] = [];
    items = {
      add: (file: File) => {
        this._files.push(file);
      },
    };
    get files(): File[] {
      return this._files;
    }
  }
  const prevDataTransfer = globalThis.DataTransfer;
  globalThis.DataTransfer = MockDataTransfer as unknown as typeof DataTransfer;

  try {
    const original = new File(["hello report"], "draft_v1.pdf", {
      type: "application/pdf",
      lastModified: 1700000000000,
    });
    const second = new File(["appendix"], "appendix.txt", {
      type: "text/plain",
      lastModified: 1700000000001,
    });

    const dt = new DataTransfer();
    dt.items.add(original);
    dt.items.add(second);

    const mockInput = { files: dt.files } as unknown as HTMLInputElement;
    const ok = ManabaFileRenamer.replaceInputFileAtIndex(mockInput, 0, "提出用レポート.pdf");

    assert.equal(ok, true);
    assert.ok(mockInput.files);
    assert.equal(mockInput.files.length, 2);
    assert.equal(mockInput.files[0].name, "提出用レポート.pdf");
    assert.equal(mockInput.files[0].type, "application/pdf");
    assert.equal(mockInput.files[0].lastModified, 1700000000000);
    assert.equal(mockInput.files[1].name, "appendix.txt");
  } finally {
    if (prevDataTransfer === undefined) {
      delete (globalThis as { DataTransfer?: typeof DataTransfer }).DataTransfer;
    } else {
      globalThis.DataTransfer = prevDataTransfer;
    }
  }
});

test("ManabaFileRenamer.findDeleteControlInRow: 日本語/英語の削除ボタンを検出する", () => {
  const deleteBtn = {
    textContent: "削除",
    value: "",
    dataset: {},
    getAttribute: () => null,
  };
  const downloadLink = {
    textContent: "report.pdf",
    value: "",
    dataset: {},
    getAttribute: (name: string) => (name === "href" ? "/files/report.pdf" : null),
  };

  const mockRow = {
    querySelectorAll: () => [downloadLink, deleteBtn],
  } as unknown as Element;

  const found = ManabaFileRenamer.findDeleteControlInRow(mockRow, ["削除", "delete", "remove"]);
  assert.equal(found, deleteBtn as unknown as Element);
});

test("ManabaFileRenamer.isCandidateUploadedFileLink: javascript: やハッシュリンクを除外する", () => {
  const validLink = {
    textContent: "kadai.pdf",
    dataset: {},
    getAttribute: (name: string) =>
      name === "href" ? "https://cit.manaba.jp/ct/report_file?id=1" : null,
  } as unknown as Element;
  const hashLink = {
    textContent: "詳細",
    dataset: {},
    getAttribute: (name: string) => (name === "href" ? "#section" : null),
  } as unknown as Element;
  const jsLink = {
    textContent: "開く",
    dataset: {},
    getAttribute: (name: string) => (name === "href" ? "javascript:void(0)" : null),
  } as unknown as Element;

  assert.equal(ManabaFileRenamer.isCandidateUploadedFileLink(validLink), true);
  assert.equal(ManabaFileRenamer.isCandidateUploadedFileLink(hashLink), false);
  assert.equal(ManabaFileRenamer.isCandidateUploadedFileLink(jsLink), false);
});

test("ManabaFileRenamer.findAnchorForFileInput: dropzoneやlabelやオーバーレイ親要素の外側をアンカーに選ぶ", () => {
  const dropzoneNode = { tagName: "DIV" };
  const inputInDropzone = {
    closest: (sel: string) => (sel === ".dropzone" ? dropzoneNode : null),
  } as unknown as HTMLInputElement;
  assert.equal(
    ManabaFileRenamer.findAnchorForFileInput(inputInDropzone),
    dropzoneNode as unknown as Element,
  );

  const labelNode = { tagName: "LABEL" };
  const inputInLabel = {
    closest: (sel: string) => (sel === "label" ? labelNode : null),
  } as unknown as HTMLInputElement;
  assert.equal(
    ManabaFileRenamer.findAnchorForFileInput(inputInLabel),
    labelNode as unknown as Element,
  );

  const wrapperSpan = {
    tagName: "SPAN",
    querySelectorAll: () => [{}],
  };
  const hiddenInput = {
    closest: () => null,
    style: { opacity: "0", position: "absolute" },
    parentElement: wrapperSpan,
  } as unknown as HTMLInputElement;
  assert.equal(
    ManabaFileRenamer.findAnchorForFileInput(hiddenInput),
    wrapperSpan as unknown as Element,
  );

  const normalInput = {
    closest: () => null,
    style: { opacity: "1", position: "static" },
    parentElement: { tagName: "FORM" },
  } as unknown as HTMLInputElement;
  assert.equal(ManabaFileRenamer.findAnchorForFileInput(normalInput), normalInput);
});

test("ManabaFileRenamer.findDeleteControlInRow: input[type=image]やimg付きリンクの削除ボタンも検出する", () => {
  const imageDeleteBtn = {
    textContent: "",
    value: "",
    alt: "",
    dataset: {},
    querySelector: () => null,
    getAttribute: (name: string) => (name === "src" ? "/button_delete-ja.png" : null),
  };
  const previewBtn = {
    textContent: "",
    value: "",
    alt: "",
    dataset: {},
    querySelector: () => null,
    getAttribute: (name: string) => (name === "src" ? "/button_docx_preview-ja.png" : null),
  };

  const mockRow = {
    querySelectorAll: () => [previewBtn, imageDeleteBtn],
  } as unknown as Element;

  const found = ManabaFileRenamer.findDeleteControlInRow(mockRow, ["削除", "delete", "remove"]);
  assert.equal(found, imageDeleteBtn as unknown as Element);
});

test("ManabaFileRenamer.applyButtonVisual: 値が同一の場合は textContent 等を再代入せず DOM 変更を抑止する", () => {
  let textWrites = 0;
  let text = "名前を指定して追加";
  const mockBtn = {
    disabled: false,
    dataset: { state: "ready" },
    title: "ファイルを選択してリネームしてから追加",
    get textContent() {
      return text;
    },
    set textContent(v: string) {
      textWrites++;
      text = v;
    },
  } as unknown as HTMLButtonElement;

  ManabaFileRenamer.applyButtonVisual(mockBtn, {
    disabled: false,
    state: "ready",
    label: "名前を指定して追加",
    title: "ファイルを選択してリネームしてから追加",
  });
  assert.equal(textWrites, 0);

  ManabaFileRenamer.applyButtonVisual(mockBtn, {
    disabled: false,
    state: "ready",
    label: "リネーム",
    title: "ファイル名を変更",
  });
  assert.equal(textWrites, 1);
  assert.equal(mockBtn.textContent, "リネーム");
});

test("ManabaFileRenamer: 提出済み画面（提出取消ボタン有り）にもリネームボタンを注入する", async () => {
  const configText = await readFile(new URL("../src/config.json", import.meta.url), "utf8");
  const config = JSON.parse(configText) as ExtensionConfig;

  const cancelBtn = {
    tagName: "INPUT",
    name: "action_ReportStudent_submitcancel",
    value: "提出取消(再提出する)",
    getAttribute: (n: string) =>
      n === "name" ? "action_ReportStudent_submitcancel" : "提出取消(再提出する)",
  };
  const submittedForm = {
    querySelector: (sel: string) => (sel.includes("提出取消") ? cancelBtn : null),
  };

  let insertedPosition = "";
  let insertedNode: unknown = null;
  const previewControl = {
    insertAdjacentElement: (pos: string, node: unknown) => {
      insertedPosition = pos;
      insertedNode = node;
    },
  };
  const row = {
    closest: (sel: string) => (sel === "form" ? submittedForm : null),
    querySelectorAll: () => [],
    querySelector: (sel: string) => (sel.includes("preview") ? previewControl : null),
  };
  const link = {
    textContent: "26G1012.pdf",
    href: "https://cit.manaba.jp/ct/course_1_report_2_100/26G1012.pdf",
    dataset: {} as Record<string, string | undefined>,
    getAttribute: (n: string) => (n === "href" ? "course_1_report_2_100/26G1012.pdf" : null),
    closest: (sel: string) => {
      if (sel === "form") return submittedForm;
      if (sel.includes("tr")) return row;
      return null;
    },
  };
  const container = {
    querySelectorAll: (sel: string) => (sel === "a[href]" ? [link] : []),
  };
  const doc = {
    querySelectorAll: (sel: string) => (sel.includes(".report-form") ? [container] : []),
  } as unknown as Document;
  const createdBtn = {
    dataset: {} as Record<string, string | undefined>,
    addEventListener: () => {},
  };
  const uiManager = {
    createRenameButton: () => createdBtn as unknown as HTMLButtonElement,
    showToast: () => {},
    showFormattedToast: () => {},
  };

  const renamer = new ManabaFileRenamer(config, uiManager, { documentRef: doc });
  renamer.scan();

  assert.equal(link.dataset.manabaExtBound, "true");
  assert.equal(insertedPosition, "afterend");
  assert.equal(insertedNode, createdBtn);
  assert.equal(createdBtn.dataset.manabaExtRole, "submitted");
});
