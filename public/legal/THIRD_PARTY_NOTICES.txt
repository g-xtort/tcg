# 第三者ソフトウェアのライセンス表記 / Third-Party Notices

このアプリ（tcg-tournament）本体は GNU Lesser General Public License v3.0 or later（[COPYING.LESSER](COPYING.LESSER)、[COPYING](COPYING)）で配布しています。
アプリに同梱、移植、または実装の参考にした第三者のソフトウェア・アルゴリズムと、そのライセンスを以下に示します。第三者コードにアプリ本体のLGPL表記を一律に付与せず、下記の元のライセンスを保持します。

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

### NetworkX 最大重みマッチング（JavaScript移植）

- 用途：スイスドローの第2回戦以降の組み合わせ最適化（一般グラフの最大重み・最大基数マッチング）
- 同梱ファイル：`public/vendor/networkx-matching.js`
- 呼び出し用の自作アダプター：`public/admin/engine/blossom.js`（アダプター自体はLGPL-3.0-or-later）
- 移植元：NetworkX の `networkx/algorithms/matching.py` 内 `max_weight_matching`
- 参照コミット：`78192bab48d7ddd56da50d5b6e9884c19867cdd5`
- ソース：https://github.com/networkx/networkx/blob/78192bab48d7ddd56da50d5b6e9884c19867cdd5/networkx/algorithms/matching.py
- ライセンス：https://github.com/networkx/networkx/blob/78192bab48d7ddd56da50d5b6e9884c19867cdd5/LICENSE.txt
- ライセンス：BSD-3-Clause。著作権・条件・免責の全文は同梱ソース先頭と `LICENSES/NetworkX-BSD-3-Clause.txt` に保持。
- 変更：2026年12月14日、PythonからJavaScriptへ移植。NetworkXのグラフAPIを辺リスト・Mapに、返却値を相手頂点配列に変更し、Python固有のデコレーターと実行時依存を除去。整数重みの最適性検査を保持。

```text
Copyright (c) 2004-2026, NetworkX Developers
Aric Hagberg <hagberg@lanl.gov>
Dan Schult <dschult@colgate.edu>
Pieter Swart <swart@lanl.gov>
All rights reserved.

Redistribution and use in source and binary forms, with or without
modification, are permitted provided that the following conditions are
met:

  * Redistributions of source code must retain the above copyright
    notice, this list of conditions and the following disclaimer.

  * Redistributions in binary form must reproduce the above
    copyright notice, this list of conditions and the following
    disclaimer in the documentation and/or other materials provided
    with the distribution.

  * Neither the name of the NetworkX Developers nor the names of its
    contributors may be used to endorse or promote products derived
    from this software without specific prior written permission.

THIS SOFTWARE IS PROVIDED BY THE COPYRIGHT HOLDERS AND CONTRIBUTORS
"AS IS" AND ANY EXPRESS OR IMPLIED WARRANTIES, INCLUDING, BUT NOT
LIMITED TO, THE IMPLIED WARRANTIES OF MERCHANTABILITY AND FITNESS FOR
A PARTICULAR PURPOSE ARE DISCLAIMED. IN NO EVENT SHALL THE COPYRIGHT
OWNER OR CONTRIBUTORS BE LIABLE FOR ANY DIRECT, INDIRECT, INCIDENTAL,
SPECIAL, EXEMPLARY, OR CONSEQUENTIAL DAMAGES (INCLUDING, BUT NOT
LIMITED TO, PROCUREMENT OF SUBSTITUTE GOODS OR SERVICES; LOSS OF USE,
DATA, OR PROFITS; OR BUSINESS INTERRUPTION) HOWEVER CAUSED AND ON ANY
THEORY OF LIABILITY, WHETHER IN CONTRACT, STRICT LIABILITY, OR TORT
(INCLUDING NEGLIGENCE OR OTHERWISE) ARISING IN ANY WAY OUT OF THE USE
OF THIS SOFTWARE, EVEN IF ADVISED OF THE POSSIBILITY OF SUCH DAMAGE.
```

旧版では利用条件を確認できない `mwmatching.py` を参照して実装していた。現在の配布物ではその実装を除去し、上記のBSD-3-ClauseのNetworkX版を移植したコードに置き換えている。この変更は過去に配布した版の許諾状態を遡って変更するものではない。

## 2. 実装の参考にしたアルゴリズム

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
