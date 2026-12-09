# 導入手順（Cloudflare Free）

大会主催者自身の Cloudflare アカウントに、Web画面・API・データベース一式を配置します。独自ドメインは不要です（`*.workers.dev` で利用できます）。

## 0. 必要なもの

- Cloudflare アカウント（Free プラン）
- Node.js 22.12 以上（npm 付属。wrangler 4 の要件）
- このリポジトリ一式

## 1. 依存関係のインストール

```powershell
npm install
```

npm 12 以降で esbuild / workerd のインストールスクリプトがブロックされた場合：

```powershell
npm install-scripts approve esbuild workerd
```

## 2. Cloudflare にログイン

```powershell
npx wrangler login
```

## 3. D1 データベースを作成

```powershell
npx wrangler d1 create tcg-tournament
```

出力された `database_id` を `wrangler.jsonc` の `d1_databases[0].database_id` に書き込みます（`00000000-...` を置き換え）。開発・試験・本番でデータベースを分けたい場合は、名前を変えて作成し、別の設定ファイル（`--config`）で使い分けてください。

## 4. 秘密情報（Secrets）を設定

```powershell
npx wrangler secret put APP_SECRET
npx wrangler secret put ADMIN_SETUP_TOKEN
```

- `APP_SECRET`：32文字以上のランダムな文字列。参加コード・セッションのハッシュ化に使います。**変更すると全ての参加コード・セッションが無効になります。**
- `ADMIN_SETUP_TOKEN`：初期管理者の登録に1回だけ使うトークン。登録後は削除しても構いません（`npx wrangler secret delete ADMIN_SETUP_TOKEN`）。

秘密情報は Git に登録しないでください（`.dev.vars` は `.gitignore` 済み）。

## 5. マイグレーション適用とデプロイ

```powershell
npm run db:migrate:remote
npm run deploy
```

表示された `https://tcg-tournament.<サブドメイン>.workers.dev` が大会のURLです。

## 6. 初期管理者の登録・動作確認

1. `https://…/admin/` を開き、初期設定トークン・ユーザー名・パスワード（10文字以上）を入力して登録します。
2. 大会を作成し、テスト用の参加者を2〜3名登録して、組み合わせ生成 → 公開 → 参加者画面での結果報告 → 締切 まで通しで確認します。
3. 確認後、テスト大会を「最終順位を確定」して終了させ、本番用の大会を作成します。

### 管理者ログインが CPU 制限エラー（1102 / Exceeded CPU）で失敗する場合

パスワードのハッシュ化（PBKDF2）の反復回数は `wrangler.jsonc` の `PBKDF2_ITERATIONS`（既定 50000、範囲 10000〜100000）です。反復回数は**管理者の登録時に記録され、以後のログインでもその回数を使う**ため、値を下げても既存の管理者には効きません。

1. `wrangler.jsonc` の `PBKDF2_ITERATIONS` を下げ（例：`"25000"`）、`npm run deploy`。
2. 既存の管理者を削除：`npx wrangler d1 execute tcg-tournament --remote --command "DELETE FROM sessions WHERE kind='admin'; DELETE FROM admin_accounts;"`
3. `ADMIN_SETUP_TOKEN` を再設定（削除済みの場合）し、`/admin/` で初期管理者を登録し直します。大会データは消えません。

大会当日より前に、本番環境で管理者ログインが成功することを必ず確認してください。

## 更新（新しい版の導入）

1. **進行中の大会がある間は更新しないでください。**
2. 管理画面「設定・保存」でバックアップ（JSON）を保存します。
3. 新しいソースを取得し、`npm install`、`npm run db:migrate:remote`、`npm run deploy` を実行します。
4. 古いタブを開いている端末は再読み込みしてください。

ロールバックが必要な場合は `npx wrangler rollback` で直前の Worker 版に戻せます（DBマイグレーションは自動では戻りません。バックアップから新しい大会として復元してください）。

## 無料枠の確認

- Cloudflare ダッシュボード → Workers & Pages → 該当 Worker → Metrics（リクエスト数・CPU時間・エラー）
- Storage & Databases → D1 → 該当DB → Metrics（読取・書込行数）

日次の上限は UTC 00:00（日本時間 09:00）にリセットされます。目安（64名・6回戦・6時間・30秒間隔）：Workers リクエスト約5万回／日（上限10万の約50%）。アカウント内の他のWorkerの利用も合算されます。

## ローカル開発

```powershell
copy .dev.vars.example .dev.vars
npm run db:migrate:local
npm run dev
```

`http://localhost:8787/admin/` を開きます（`.dev.vars` の `ADMIN_SETUP_TOKEN` で初期管理者を登録）。
