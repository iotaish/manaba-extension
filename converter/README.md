# `.key` → `.pdf` 変換サーバー（ローカル優先 / Docker・Cloudflare 対応）

manaba（特に `Ｗｅｂプログラミング情工` 等のモダン Keynote ファイル）で配布される `.key`
ファイルには `QuickLook/Preview.pdf` が同梱されないため、拡張機能単体で PDF
を抽出できない場合にこの変換サーバーを利用できます。

## 1. ローカルで起動（推奨・クラウド送信なし）

### macOS（Keynote.app または LibreOffice を自動使用）

```sh
bun run converter
```

### Windows（LibreOffice を自動使用）

[LibreOffice](https://www.libreoffice.org/) をインストールした状態で実行します。

```powershell
bun run converter
```

起動後、拡張機能のポップアップ設定「変換エンドポイント URL」に以下を入力して保存してください：

```text
http://127.0.0.1:8787/convert
```

## 2. コンテナ / Cloudflare Containers での起動（任意）

```sh
docker build -t manaba-key-converter ./converter
docker run --rm -p 8787:8787 manaba-key-converter
```

日本語スライドの文字化けを防ぐため `fonts-noto-cjk` および `libreoffice-l10n-ja` を同梱しています。
