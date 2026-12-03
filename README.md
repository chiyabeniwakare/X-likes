# いいねした投稿

X（Twitter）でいいねした投稿を、ジャンル分けして埋め込み表示するための静的サイトです。GitHub Pages で公開することを想定しています。

## 見方

ページを開くとパスワードの入力画面が出ます。正しいパスワードを入れると、このブラウザの中だけでデータが復号されます。パスワード自体はサーバーに送られません。

「このブラウザで記憶」にチェックを入れると、派生した鍵だけをこのブラウザに保存します（パスワードそのものは保存しません）。同じ端末で開き直すときに再入力を省略できます。

## できること

- ジャンルボタンで絞り込み（モバイルでもタップできます）
- 本文・名前・ユーザー名での検索
- 新しいいいね順の一覧（20件ずつ読み込み）
- 公式の X 埋め込み。埋め込みが失敗した投稿は、作者・日付・本文と「Xで開く」リンクのカードで表示します

## GitHub Pages の出し方

1. このリポジトリを GitHub に置きます（公開リポジトリでも、いいね本文は暗号化されています）。
2. リポジトリの Settings → Pages で、Source を **GitHub Actions** にします。
3. `main` ブランチへ push すると、`.github/workflows/pages.yml` が `site/` フォルダを Pages にデプロイします。

公開 URL は `https://<user>.github.io/X-likes/` の形になります。サイト内のパスは相対指定なので、プロジェクトサイトでも動きます。

## データの更新（再暗号化）

いいね一覧を更新したあとは、平文の JSON を `site/` の外に置き、環境変数 `XLIKES_PASSWORD` を設定してから暗号化スクリプトを走らせます。**パスワードをチャットやコミット、コマンドライン引数に書かないでください。**

```sh
# 平文データセットを組み立てる（元データがあるとき）
python3 tools/build-dataset.py --src /path/to/x-likes-organize --out /path/to/data/likes.json

# 暗号化して site/ に data.enc と data.meta.json を書き出す
# XLIKES_PASSWORD はあらかじめ環境変数へ。echo したりファイルに残したりしない
node tools/encrypt.mjs --in /path/to/data/likes.json --out-dir site
```

- 鍵導出: PBKDF2-SHA256（31万回以上）
- 暗号: AES-256-GCM（ランダムな salt と IV）
- 平文は gzip してから暗号化します
- `data/` や `likes.json` などの平文は `.gitignore` 対象です。**絶対にコミットしないでください**

暗号化パラメータ（回数・アルゴリズム）は `site/data.meta.json` に入っています。salt と IV は秘密ではありません。

## 構成

```
site/                 公開する静的ファイル（暗号化済みデータ含む）
  index.html
  app.js
  style.css
  data.enc
  data.meta.json
  .nojekyll
tools/                データ組み立て・暗号化
.github/workflows/pages.yml
```

## 注意

いいねは本来プライベートなものです。URL を知っている人がパスワードも知っていれば読めます。パスワードは共用しすぎないでください。
