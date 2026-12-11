# 第三者ソフトウェアのライセンス表記 / Third-Party Notices

このアプリ（tcg-tournament）本体は GNU Lesser General Public License v3.0 or later（[COPYING.LESSER](COPYING.LESSER)、[COPYING](COPYING)）で配布しています。
アプリに同梱、または実装の参考にした第三者のソフトウェア・アルゴリズムと、そのライセンスを以下に示します。

## 1. アプリに同梱しているもの

### qrcode-generator 2.0.4

- 用途：参加者用 URL の QR コード生成
- 同梱ファイル：`public/vendor/qrcode.mjs`（`node_modules/qrcode-generator/dist/qrcode.mjs` を `scripts/copy-vendor.mjs` でそのまま複製。ファイル先頭の著作権表示を保持）
- 配布元：https://github.com/kazuhikoarase/qrcode-generator
- ライセンス：MIT License

```text
MIT License

Copyright (c) 2009 Kazuhiko Arase

URL: http://www.d-project.com/

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

"QR Code" は株式会社デンソーウェーブの登録商標です。
The word "QR Code" is a registered trademark of DENSO WAVE INCORPORATED.

## 2. 実装の参考にしたアルゴリズム

以下はコードを同梱しておらず、このアプリ用に JavaScript で書き起こしたものです。出典を明記します。

### 最大重みマッチング（Edmonds の Blossom 法）— `public/admin/engine/blossom.js`

- アルゴリズム：Jack Edmonds の Blossom 法。Zvi Galil, "Efficient Algorithms for Finding Maximum Matching in Graphs", ACM Computing Surveys, 1986 に基づく O(n³) 解法
- 実装の構成は、Joris van Rantwijk 氏の Python 実装 `mwmatching.py`（https://jorisvr.nl/article/maximum-matching）に沿っています
- 注記：`mwmatching.py` の公開ページおよびソースには、ライセンスや利用条件の記載が見当たりません（2026年12月確認）。同じ Python 実装を元にしたコードは NetworkX（`networkx.algorithms.matching.max_weight_matching`、BSD-3-Clause）にも収録されています

### 疑似乱数生成（mulberry32）— `public/admin/engine/rng.js`

- アルゴリズム：mulberry32（Tommy Ettinger 氏考案の 32 ビット疑似乱数生成法）

## 3. 開発・導入時にのみ使うもの（アプリには同梱しない）

以下は `npm install` で各利用者の環境にダウンロードされ、Cloudflare への公開・テストに使います。公開されるアプリ本体には含まれません。各ライセンス本文は `node_modules/<パッケージ名>/` 内にあります。

| パッケージ | バージョン | ライセンス | 用途 |
|---|---|---|---|
| wrangler | 4.172.1 | MIT OR Apache-2.0 | Cloudflare への公開・ローカル実行 |
| @cloudflare/workers-types | 5.20261207.1 | MIT OR Apache-2.0 | 型定義 |
| typescript | 7.0.2 | Apache-2.0 | 型チェック |
| vitest | 4.1.12 | MIT | テスト |
| qrcode-generator | 2.0.4 | MIT | 上記1の同梱元 |

これらが依存する多数のパッケージも同様にダウンロードされます。一覧は `package-lock.json` を参照してください。
