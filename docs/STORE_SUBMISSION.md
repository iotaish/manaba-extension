# 拡張機能ストア公開手順・審査用テンプレート (Firefox / Chrome / Edge)

`manaba Extension` を **Mozilla Firefox Add-ons (AMO)**、**Google Chrome Web Store (CWS)**、**Microsoft Edge Add-ons** へ公開するためのビルド手順・審査入力項目まとめです。

---

## 1. ストア別パッケージのビルド

```sh
bun run check    # biome:check / typecheck / build / unit tests
bun run package  # sh scripts/package.sh を実行
```

生成される成果物（`dist/` 配下。GitHub Releases の `release.yml` でも自動添付されます）：

| ストア | アップロードするファイル | 備考 |
| --- | --- | --- |
| **Firefox Add-ons (AMO)** | `dist/manaba-extension_firefox_vX_Y_Z.zip` | `"background.scripts"` + `browser_specific_settings.gecko` 構成 |
| **Firefox 審査用ソースコード** | `dist/manaba-extension_source_vX_Y_Z.zip` | AMO の「ソースコード提出」欄へ添付（`key2pdf.bundle.js` の再現用） |
| **Chrome Web Store** | `dist/vX_Y_Z.zip` | `"background.service_worker": "background_sw.js"` 構成（`gecko` 削除済み・GitHub Release 添付） |
| **Microsoft Edge Add-ons** | `dist/vX_Y_Z.zip` | Chrome 版と同一パッケージを使用可能（GitHub Release 添付） |
| **Firefox 個人配布（unlisted 署名済み）** | `dist/vX_Y_Z.xpi` | `bun run sign:xpi` で生成、`--upload` で GitHub Release へ添付（7節参照） |

> [!NOTE]
> ローカルの Chrome / Edge で動作確認する場合は、`bun run build`（または `bun run package`）の実行後に、`chrome://extensions`（または `edge://extensions`）のデベロッパーモードから「パッケージ化されていない拡張機能を読み込む」で `dist/chromium/` を指定できます。Firefox は `about:debugging` から `dist/firefox/manifest.json` を読み込めます（`src/` は未コンパイルの TypeScript を含むため必ず `dist/firefox/` を使用してください）。

---

## 2. ストア共通メタデータ（コピー＆ペースト用）

- **拡張機能名**: `manaba Extension`
- **概要（132文字以内）**:
  `manaba の提出ファイルリネーム、Apple Keynote (.key) のブラウザ内自動 PDF 変換・プレビュー、複数ウィンドウでの資料同時表示を提供します。`
- **詳細説明（日本語）**:
  ```text
  manaba（*.manaba.jp）での課題提出と資料閲覧をより快適にするクロスブラウザ拡張機能です。すべての主要処理はブラウザ内で完結し、外部サーバーへのデータ送信は一切行いません。

  【主な機能】
  1. 提出ファイルのリネーム & ドロップ提出
  - レポート提出画面のファイル選択欄横に「リネーム」（自動送信型では「名前を指定して追加」）ボタンを表示し、アップロード前にブラウザ上でファイル名を変更できます。
  - 下書き・提出済みファイル一覧の横にも「リネーム」ボタンを追加し、締切ガードと元ファイルバックアップ退避を備えた安全トランザクションでリネーム・再提出できます。
  - Windows / macOS 禁止文字の自動サニタイズ、全角・空白・拡張子変更の警告、ドロップ時のリネーム確認、命名プリセット・履歴チップに対応しています。

  2. Apple Keynote（.key）の自動 PDF 変換 & 事前プレビュー
  - サーバー不要・ブラウザ内完結（Windows / macOS / Linux 対応）で .key ファイルを PDF に変換します。
  - .key リンクを含むページを開いた時点で事前変換し、「PDF表示」ボタンからブラウザ上でそのままプレビューできます。
  - リンククリック時も自動的に PDF へ変換して保存します（変換できない場合の元ファイル保存フォールバック付き）。
  - 必要に応じてローカル変換サーバー等を任意設定することも可能です（初期値は未設定）。

  3. プレビューの複数同時表示 & 資料閲覧の効率化
  - manaba 標準の「表示」ボタンで複数の資料や変換済み .key PDF を同時に別タブまたは別ウィンドウで並べて閲覧できます。
  - コースニュースなどの PDF 添付リンク横にも「PDF表示」ボタンを追加し、ダウンロードせずにブラウザ上で閲覧できます。
  - .md / .txt / ソースコード類を安全な内蔵レンダラでプレビュー表示できます。
  - 個別コンテンツページの上下に前後ナビゲーションと全ページジャンプを追加し、講義資料のまとめて ZIP 保存にも対応します。
  - 添付ファイルのダウンロードリンククリック時の挙動を「背面タブ（初期設定）」「直接保存」「標準」から選択できます。

  4. ホーム画面・未読管理・外観の快適化
  - 非表示に設定した課題の通知マーク・バッジも非表示にします。
  - 掲示板・コースニュースの「すべて既読」一括既読化ボタンを追加します。
  - ホーム画面での未提出課題と残り時間表示（.ics カレンダー保存対応）、ステータスアイコン直行リンク、今日の曜日ハイライト・コース検索・「その他の曜日」折りたたみ、未読ニュースまとめを提供します。
  - テキスト課題の自動下書き保存・復元と文字数／単語数／文数カウンターを追加します。
  - チラつきなしのダークモード（ライト／ダーク／自動）と本文中の URL 自動リンク化に対応しています。

  【プライバシーについて】
  個人情報・閲覧履歴・認証情報・提出ファイルの内容などを収集・外部送信することは一切ありません。設定・下書き・履歴等のデータはすべて端末内のブラウザストレージにのみ保存されます。
  プライバシーポリシー: https://github.com/iotaish/manaba-extension/blob/main/PRIVACY.md
  ```
- **プライバシーポリシー URL**:
  `https://github.com/iotaish/manaba-extension/blob/main/PRIVACY.md`
- **サポート / ホームページ URL**:
  `https://github.com/iotaish/manaba-extension`

---

## 3. Chrome Web Store 公開情報・審査用入力内容

### 公開情報

- **アイテム ID**: `edamlphilokcpeejnfmofmfahhppomkn`
- **ストア URL**: `https://chromewebstore.google.com/detail/edamlphilokcpeejnfmofmfahhppomkn`
- **カテゴリ / 言語**: 教育 / 日本語
- **公開設定**: 公開 / 料金なし / すべての地域
- **バージョン更新手順**: `bun run package` で `dist/vX_Y_Z.zip` を生成し、Chrome ウェブストア デベロッパー ダッシュボードの「パッケージ」タブから新しいパッケージをアップロードして審査に提出します。

### Single Purpose（単一目的）

```text
Enhance usability on manaba (*.manaba.jp) by enabling safe file renaming for assignment submissions, local in-browser conversion/preview of Apple Keynote (.key) files to PDF, multi-window previewing, and reading/course-management helpers.
```

### Permission Justifications（権限の理由）

- **`Host permission (https://*.manaba.jp/*)`**:
  ```text
  Required to inject rename, preview, navigation, draft backup, unread batch-read, and theme UI controls onto manaba course and assignment pages, intercept .key file downloads on manaba, and fetch .key/material files within the user's authenticated manaba session for local in-browser PDF conversion and preview.
  ```
- **`storage`**:
  ```text
  Stores user preferences and local helper state strictly on the user's device (feature toggles, theme preference, home view collapse/hidden courses, local text-report drafts, rename preset history, and an optional user-specified local converter URL). No data is synced or sent to developer servers.
  ```
- **`downloads`**:
  ```text
  Detects .key file downloads initiated on *.manaba.jp so they can be converted locally into .pdf and saved via chrome.downloads, saves manaba attachment files directly when the user selects the silent download mode, exports bulk ZIP archives/.ics files locally, or backs up files locally if a rename transaction is interrupted.
  ```
- **`webRequest`**:
  ```text
  Used strictly in non-blocking mode (responseHeaders listener on https://*.manaba.jp/*) to read Content-Disposition filenames for .key downloads so the converted PDF retains the correct filename. No requests are blocked or modified.
  ```
- **Remote Code Declaration**:
  - **No, I am not using remote code.**
  - 補足メモ（必要な場合）:
    ```text
    All JavaScript (including key2pdf.bundle.js) is packaged locally inside the extension. The optional "converterEndpointUrl" field in the popup is empty by default and only sends raw .key bytes as FormData if the user explicitly configures their own local or private conversion server; no remote scripts or executable code are ever fetched or evaluated.
    ```
- **Data Usage（データ使用開示）**:
  - 個人データ・履歴・認証情報などの収集項目はすべて **未選択（収集なし）**。

---

## 4. Mozilla Firefox Add-ons (AMO) 審査用入力内容

1. **アップロードファイル**: `dist/manaba-extension_firefox_vX_Y_Z.zip`
2. **ソースコード提出（Source Code Submission）**:
   - 「Does your add-on contain minified, concatenated, or otherwise machine-generated code?」→ **Yes** を選択し、`dist/manaba-extension_source_vX_Y_Z.zip` をアップロードします。
   - **Notes for Reviewers**:
     ```text
     This extension is written in TypeScript under `src/` and bundled into unminified IIFE JavaScript files (`background.js`, `content.js`, `popup/popup.js`) via `Bun.build` (`minify: false`). It also includes `src/vendor/key2pdf.bundle.js`, which is built from the unminified source in `vendor/key2pdf/` (included in the uploaded source archive).

     Build environment:
     - Bun v1.x (https://bun.sh/)
     - Standard POSIX shell + zip

     Steps to reproduce `src/vendor/key2pdf.bundle.js` and the extension zip:
     1. bun install --frozen-lockfile
     2. bun run sync:key2pdf
     3. sh scripts/package.sh

     Note on `vendor/key2pdf/vendor/iwork_parser_base.js`: this is derived from Apple iWork viewer protobuf/snappy decoder (MIT License, see `src/vendor/LICENSE.iwork-viewer` and `src/vendor/THIRD_PARTY_NOTICES.md`).
     Testing note: live testing requires a Japanese university manaba (*.manaba.jp) student account, though unit tests can be run offline via `bun run check`.
     ```
3. **Data Collection Permissions**:
   - `manifest.json` 内の `browser_specific_settings.gecko.data_collection_permissions.required: ["none"]` に対応。

---

## 5. Microsoft Edge Add-ons 審査用入力内容

1. **アップロードファイル**: `dist/vX_Y_Z.zip`
2. **ストアロゴ (300×300 PNG)**: `assets/store/icon300.png`
3. **テストメモ（Notes for certification）**:
   ```text
   This extension targets manaba LMS (https://*.manaba.jp/*), which requires an authenticated university student/faculty account. All file renaming and .key-to-.pdf conversion logic executes locally in the browser without external telemetry.
   ```

---

## 6. 各ストアに用意するスクリーンショット目安
- **用意済みスクリーンショット（`1280×800` PNG・個人情報差し替え済み）**:
  - `assets/store/screenshots/home-light.png`（ホーム画面・ライトモード）
  - `assets/store/screenshots/home-dark.png`（ホーム画面・ダークモード）
- **Chrome Web Store**: `1280×800` または `640×400` PNG/JPEG（1〜5枚）、`128×128` アイコン（`src/icons/icon128.png`）
- **Microsoft Edge Add-ons**: `1280×800` 推奨（最低1枚）、`300×300` ロゴ（`assets/store/icon300.png`）
- **Firefox AMO**: スクリーンショット（任意だが推奨、`1280×800` 等）
  - おすすめ撮影カット:
    1. レポート提出画面（「+ ファイル追加」「名前を指定して追加」とリネームダイアログ）
    2. 資料ページ（「PDF表示」ボタンと変換された `.key` スライドプレビュー）
    3. ポップアップ設定画面

---

## 7. Firefox 未収載（unlisted）.xpi の個人署名と self-hosted 自動更新

AMO のストア listing とは別に、unlisted 署名済み `.xpi` を GitHub Releases で個人配布する運用をサポートしています。

1. GitHub Actions（[.github/workflows/release.yml](../.github/workflows/release.yml)）で自動実行する場合は、リポジトリの GitHub Secrets に `AMO_JWT_ISSUER` / `AMO_JWT_SECRET` を登録しておきます（ローカルで手動署名・アップロードする場合のみプロジェクト直下の `.env` に記載します。いずれもコミット禁止）。キーは <https://addons.mozilla.org/developers/addon/api/key/> で発行します。
   ```sh
   AMO_JWT_ISSUER=user:xxxx:xxx
   AMO_JWT_SECRET=xxxxxxxxxxxxxxxx
   ```
   ```sh
   # ローカルの .env から GitHub Secrets へ一括登録する例
   gh secret set -f .env
   ```
1. 署名済み `.xpi` の生成とアップロードは以下で実行します。
   ```sh
   bun run sign:xpi                 # dist/vX_Y_Z.xpi を生成（Chromium専用の background_sw.js は除外）
   sh scripts/sign_xpi.sh --upload   # GitHub Release vX.Y.Z へ .xpi をアップロード（--clobber）
   ```
1. 自動更新の仕組み:
   - `src/manifest.json` の `browser_specific_settings.gecko.update_url` がリポジトリ直下の [updates.json](../updates.json) を指します。
   - `updates.json` の `addons["manaba-extension@chibatech.ac.jp"].updates` に、各バージョンの `releases/download/vX.Y.Z/vX_Y_Z.xpi` URL を記載します。
   - バージョンを上げる際は `src/manifest.json` の `version` と `updates.json` のエントリを同期してください（`tests/store_manifest_and_background_test.ts` で整合性を検証しています）。
