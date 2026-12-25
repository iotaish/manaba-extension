# Privacy Policy / プライバシーポリシー — manaba Extension

Last updated: 2026-11-30

## 日本語（Japanese）

**manaba Extension**（以下「本拡張機能」）は、利用者のプライバシーを尊重し、個人情報の保護を最優先に設計されています。

### 1. 収集するデータについて
本拡張機能は、利用者の個人情報、閲覧履歴、認証情報、課題提出ファイルの内容、アクセス解析データ、トラッキングデータを**一切収集・保存・外部送信しません**。

### 2. ローカル処理とストレージの利用
- **リネーム機能・`.key` → `.pdf` 変換機能**:
  ファイルのアップロード前リネームおよび Apple Keynote（`.key`）ファイルの PDF 変換処理（ZIP 内蔵プレビュー抽出および内蔵 `.iwa` レンダラによる変換）は、すべて利用者のブラウザ内でローカル実行されます。
- **設定・補助データの保存（`storage.local` / `localStorage`）**:
  各機能のオン／オフ設定、任意設定の変換サーバー URL、テキスト課題の下書きバックアップ、ホーム画面の折りたたみ／非表示コース状態、リネーム履歴・プリセット、および FOUC 防止用のテーマ設定キャッシュのみを端末内のブラウザストレージに保存します。開発者のサーバーや第三者へ同期・送信されることはありません。

### 3. 権限の利用目的
- `https://*.manaba.jp/*`: manaba の課題提出ページ・資料ページ上でリネーム UI・プレビュー UI を表示し、ページ上の `.key` ファイルをブラウザ内で取得・変換するため。
- `storage`: 拡張機能の設定（トグル状態や任意の変換エンドポイント URL）を端末内に保存するため。
- `downloads` / `webRequest`: manaba 上で `.key` ファイルをダウンロードする際、`Content-Disposition` ヘッダから元ファイル名を取得し、変換済み `.pdf` ファイルとして保存するため、および利用者が「直接保存」モードを選択した際に manaba の添付ファイルを直接保存するため（`webRequest` は非ブロッキングのヘッダ参照のみに使用）。

### 4. 任意の外部／ローカル変換エンドポイントについて
設定画面の「変換エンドポイント URL」は**初期状態で空（無効）**であり、未設定のまま拡張機能単体で動作します。
利用者が明示的にローカルサーバー（`http://127.0.0.1:8787/convert` 等）または自身で管理するサーバー URL を入力した場合に限り、`.key` ファイルが当該ユーザー指定 URL へ送信されます。開発者が運営する外部サーバーへの送信は一切ありません。

### 5. 第三者への提供
本拡張機能は、いかなるデータも第三者へ販売・共有・提供しません。

### 6. お問い合わせ
本拡張機能に関するお問い合わせは、GitHub リポジトリの Issue までお願いいたします。
https://github.com/iotaish/manaba-extension/issues

---

## English

**manaba Extension** is designed with user privacy as a top priority.

### 1. Data Collection
This extension **does not collect, store, or transmit** any personal information, browsing history, credentials, submitted file contents, analytics, or telemetry data to the developer or any third party.

### 2. Local Processing & Storage
- **File Renaming & `.key` to `.pdf` Conversion**: All file renaming and Keynote (`.key`) to PDF conversion (embedded preview extraction and built-in `.iwa` rendering) run 100% locally inside your browser.
- **Settings & Local State (`storage.local` / `localStorage`)**: Only your feature preferences, optional custom converter URL, local text-report drafts, home view collapse/hidden-course preferences, rename preset history, and a theme cache for FOUC prevention are stored locally in browser storage. None of this data is synced or transmitted to the developer or any third party.

### 3. Permissions Usage
- `https://*.manaba.jp/*`: Injects rename and PDF preview controls on manaba pages and fetches `.key` resources within your active session for local conversion.
- `storage`: Persists user settings locally.
- `downloads` & `webRequest` (non-blocking `responseHeaders` inspection only): Detects `.key` downloads on `*.manaba.jp`, reads the original filename from `Content-Disposition`, saves the locally converted `.pdf` file, and directly saves manaba attachment files when the user selects the "silent" download mode.

### 4. Optional User-Configured Conversion Endpoint
The "Converter Endpoint URL" setting is **empty (disabled) by default**. Only if a user explicitly configures a custom endpoint (such as a local converter running on `127.0.0.1`), `.key` bytes are sent solely to that user-specified URL.

### 5. Contact
For questions or privacy inquiries, please open an issue at:
https://github.com/iotaish/manaba-extension/issues
