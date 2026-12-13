# TCG大会運営Webアプリ（モンコレTCG スイスドロー）

モンスター・コレクションTCG のスイスドロー大会を運営するためのWebアプリです。参加者は各自のスマートフォンで卓番号・対戦相手を確認し、結果を報告します。運営者はブラウザで組み合わせ生成・結果確定・順位確定を行います。

- 配信：Cloudflare Workers Static Assets（静的ファイルはWorkerを通さず配信）
- API：Cloudflare Workers（`/api/v1/*`、TypeScript）
- DB：Cloudflare D1（正本）
- マッチング・得点・MWP・オポーネント・順位計算：**管理者のブラウザ内**で実行（純粋なJSモジュール）
- 目標：Cloudflare Free の範囲で月額0円。大会主催者自身の Cloudflare アカウントへ導入（セルフホスティング）

タイマー・並行開催・総合ランキング（v0.2）の操作は [docs/features-v0.2.md](docs/features-v0.2.md) を参照してください。

v0.3では [大会参加申込](docs/applications.md) を追加しています。大会別URL・QRから名前を申し込み、運営が承認すると参加者に登録されます。

要件定義：`TCG_Tournament_Web_Requirements_v0.2.md`（リポジトリ外）

## 大会管理者の方へ

ご自身の Cloudflare アカウント（無料）への設置方法は **[docs/deploy.md](docs/deploy.md)** にまとめています。Node.js のインストールから順に説明しているので、事前の準備は不要です。設置済みアプリの更新は [新しい版への更新](docs/deploy.md#新しい版への更新)、大会当日の操作は [docs/operations.md](docs/operations.md) を参照してください。

## 画面

| パス | 役割 |
|---|---|
| `/` | 入口（未終了の大会が複数ある場合、参加者は次の画面で大会を選択） |
| `/admin/` | 運営者画面（ダッシュボード／参加者／参加申込／組み合わせ・結果／順位／罰則・裁定／タイマー／名簿・総合ランキング／設定・保存） |
| `/player/?event=<id>` | 参加者画面（大会共通URL・QRコードのリンク先。個別参加コードで本人認証。`event` がない場合は大会を選択） |
| `/apply/?event=<id>` | 参加申込画面（名前の登録・承認状況確認・承認後の参加コード受取） |

## クイックスタート（ローカル）

```powershell
npm install
npm install-scripts approve esbuild workerd   # npm 12 以降でインストールスクリプトを許可する場合
copy .dev.vars.example .dev.vars              # APP_SECRET / ADMIN_SETUP_TOKEN を設定
npm run db:migrate:local
npm run dev
```

ブラウザで `http://localhost:8787/admin/` を開き、`.dev.vars` の `ADMIN_SETUP_TOKEN` を使って初期管理者を登録します。

本番導入は [docs/deploy.md](docs/deploy.md) を参照してください。

## テスト

```powershell
npm test            # 単体テスト（得点表・MWP・オポーネント・同率処理・Blossom法・ペアリング・64名6回戦・タイマー・総合ランキング・画面の通信処理）
npm run test:e2e    # wrangler dev + ローカルD1 を起動し、REST API を実際に呼ぶ結合テスト
npm run typecheck
```

## 構成

```text
public/                 静的資産（そのまま配信）
  index.html            入口
  admin/                運営者画面
    engine/             マッチング・集計エンジン（blossom.js / pairing.js / standings.js / series.js / fraction.js / rng.js）
    views/              各画面
  player/               参加者画面
  apply/                参加申込画面
  shared/               rules.js（公式得点表・回戦数。Workerと共用）, timer.js, api.js, ui.js, style.css
  vendor/qrcode.mjs     QRコード生成（qrcode-generator, MIT）
src/                    Workers（REST API）
  worker.ts, router.ts
  routes/               common / admin / applications / rounds / player / timer / series / backup
  lib/                  auth（セッション・CSRF・試行制限）, db（ガード付きバッチ・監査・冪等性）, crypto, http
  database/snapshot.ts  一貫スナップショット読取
migrations/             D1 スキーマ
tests/unit, tests/e2e   テスト
scripts/                部品コピー、Cloudflare実環境の試験
docs/                   導入・運用手順
```

## 設計上の要点

- **原子性**：D1 の `batch()`（トランザクション）の先頭にガード文（`_guard` 表の CHECK 制約）を置き、revision・状態・版番号が想定どおりでなければバッチ全体を失敗させます。条件付き UPDATE が0行でも成功してしまう問題を避けるためです。
- **楽観的排他**：大会 `revision` は登録・棄権・結果・罰則・回戦状態の変更で増えます。下書きは計算元 revision を持ち、公開時に一致しなければ 409 で拒否されます。申込の受付とタイマーは `revision` を増やさず、それぞれの版番号で排他します（申込の承認は参加者が増えるため `revision` も増えます）。
- **冪等性**：結果報告・承認・公開・締切・運営確定・最終確定は冪等性キーで再送を二重処理しません。
- **DB制約**：得点は公式得点表と一致しなければ CHECK 制約で拒否。`UNIQUE(round_id, player_id)` で1回戦内の選手重複、`UNIQUE(round_id, table_number)` で卓重複を防止。
- **厳密計算**：MWP・オポーネントは BigInt の有理数で比較し、表示用の丸め値で順位を比較しません。
- **マッチング**：第2回戦以降は Edmonds の Blossom 法による最大重み完全マッチングで、再戦組数 → 不戦勝の重複 → 得点差（二乗和）→ シード付き乱数 の辞書式優先順位を全体最適化します（64名で数十ms）。

## アプリ上の前提（要件定義 第18章の提案を採用）

依頼者確認待ちの事項は、要件定義書の「現時点の提案」を採用しています。

| ID | 採用した仕様 |
|---|---|
| Q01 | 片方が報告し相手が承認で確定。相手が異なる内容を報告すると「不一致」となり運営裁定。反則・不戦勝は参加者から申告不可（運営のみ） |
| Q02 | 再戦組数最小化を最優先、次に得点差（二乗和）最小 |
| Q03 | 不戦勝は未経験者・低得点者を優先。卓番号は上位得点帯から若い番号 |
| Q04 | 上限64名。2名は1回戦。65名以上は未対応 |
| Q05 | 実戦0の選手は MWP・オポーネント未算出として表示し、順位への扱いは運営裁定（並び順では未算出を同得点内の末尾に置く）。棄権・失格は順位表に状態を明示 |
| Q06 | 公開済み対戦は自動変更しない（訂正時は影響確認を必須化）。途中参加は確認ダイアログ付きで登録・申込承認とも可、次の組み合わせから対象 |
| Q07 | 運営発行の個別コード（10文字）＋大会共通URL/QR |
| Q08 | 大会内の公開順位のみ（参加者認証が必要）。保存期間は主催者が決定 |
| Q09 | タイマー・複数大会並行・設定コピーを実装。PWA は未実装 |
| Q10 | PBKDF2-SHA256（既定5万回、`PBKDF2_ITERATIONS` で1万〜10万回に調整）。開発機の実測で10万回≈10.8ms・5万回≈5.6ms のため、Free の CPU 10ms 制限を考慮して5万回を既定とした。総当たり対策としてログイン試行制限（15分10回）と10文字以上のパスワードを併用。Cloudflare のテスト環境では5万回でのログインに成功（CPU時間の計測範囲と結果は [試験記録](docs/cloudflare-test-2026-12-13.md)）。長時間の負荷は未検証 |
| Q11 | 通信障害・無料枠超過時は紙で記録し、復旧後に運営が代行入力（[docs/operations.md](docs/operations.md)）。未保存の可能性は画面に明示 |
| Q12 | GitHub で配布。ライセンスは LGPL-3.0-or-later（下記「ライセンス」）。名称は未決定 |

その他の解釈：

- 同率解消の「不戦勝数」には奇数人数による不戦勝（bye）と裁定による不戦勝の両方を含めます。
- 罰則の比較は（最も重い罰則, 警告数, 注意数）の辞書式で軽い方を上位とします。
- 同じ相手と複数回対戦した場合、オポーネントは対戦ごとに相手MWPを平均します。
- 欠席等の不戦勝（実在の相手あり）も「対戦済み」として再戦回避の対象にします。

## ライセンス

Copyright (C) 2026 g-xtort

各画面のフッターからソースコード、ライセンス、第三者表記を確認できます。ライセンス本文は `/legal/` 以下でも配信します。自作コードは `LGPL-3.0-or-later`、同梱するQR生成コードはMIT、NetworkXの最大重みマッチング移植はBSD-3-Clauseで、第三者の著作権表示・ライセンスを保持しています。

ライセンス文書の原本はルートの `COPYING`、`COPYING.LESSER`、`THIRD_PARTY_NOTICES.md` です。`npm run sync:legal` で配信用コピーを同期します。`npm install`、`npm run dev`、`npm run deploy` でも自動で同期します。NetworkX移植の参照コミットと変更点は [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md) を参照してください。

このプログラムはフリーソフトウェアです。Free Software Foundation が公表した GNU 劣等一般公衆利用許諾書（GNU Lesser General Public License）のバージョン 3、または（任意で）それ以降のバージョンが定める条件の下で、再頒布や改変ができます（SPDX: `LGPL-3.0-or-later`）。

このプログラムは有用であることを願って頒布されますが、**全くの無保証**です。商業可能性の保証や特定目的への適合性は、言外に示されたものも含め全く存在しません。詳しくはライセンス本文を参照してください。

- [COPYING.LESSER](COPYING.LESSER)：GNU Lesser General Public License v3.0（本文）
- [COPYING](COPYING)：GNU General Public License v3.0（LGPL v3 が参照する本文）
- [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)：同梱・参考にした第三者ソフトウェアのライセンス表記（qrcode-generator：MIT など）

This program is free software: you can redistribute it and/or modify it under the terms of the GNU Lesser General Public License as published by the Free Software Foundation, either version 3 of the License, or (at your option) any later version. This program is distributed in the hope that it will be useful, but WITHOUT ANY WARRANTY; without even the implied warranty of MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE. See the GNU Lesser General Public License for more details.

