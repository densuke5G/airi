# 個人用ブラウザ版のデプロイ（iPhoneのホーム画面で使う）

このフォークの`apps/stage-web`を自分のCloudflareアカウントへ置き、iPhoneのSafariからホーム画面に追加して使うための手順です。
ワークフローは[`.github/workflows/deploy-personal-web.yml`](../../.github/workflows/deploy-personal-web.yml)です。

上流の`deploy-cloudflare-workers.yml`とは別のSecret名を使います。上流のワークフローがこのアカウントへデプロイすることはありません。

## 仕組み

```mermaid
flowchart LR
  GH["GitHub Actions<br/>develop へのpush・手動実行"] -->|25 MiB超のwasm・フォント| R2["Cloudflare R2<br/>公開バケット"]
  GH -->|残りの静的ファイル| W["Cloudflare Workers<br/>静的アセット"]
  A["Cloudflare Access<br/>本人のメールだけ"] --- W
  P["iPhone Safari<br/>ホーム画面のAIRI"] --> W
  P --> R2
  P -->|HTTPS・トークン| M["GCP VM の Metrodoros<br/>Cloudflare Tunnel 経由"]
```

- Workersの静的アセットは1ファイル25 MiBまでです。ビルドには30 MiB前後のwasmとフォントがあるため、上流と同じく`unplugin-basemove`でR2へ移し、URLを書き換えます。
- R2へ移るのは上流と同じ公開アセット（wasm、フォント、同梱モデル）だけです。会話・記憶・APIキーは含みません。
- `AIRI_WEB_WORKER_NAME`を設定するまで、ワークフローは何もしません。

## 1. Cloudflareの準備

1. **R2バケット**を作り、公開アクセス（r2.devのサブドメイン、または独自ドメイン）を有効にします。公開URLを控えます。
2. バケットのCORSに、ブラウザ版を置くOriginからの`GET`と`HEAD`を許可します。

   ```json
   [
     {
       "AllowedOrigins": ["https://<ブラウザ版のドメイン>"],
       "AllowedMethods": ["GET", "HEAD"],
       "AllowedHeaders": ["*"],
       "MaxAgeSeconds": 86400
     }
   ]
   ```

3. **R2のAPIトークン**（S3互換、対象バケットのオブジェクト読み書き）を作ります。アクセスキーID、シークレット、S3エンドポイント（`https://<アカウントID>.r2.cloudflarestorage.com/<バケット名>`の形）を控えます。
4. **WorkersのAPIトークン**を「Edit Cloudflare Workers」のテンプレートで作ります。
5. アカウントIDを控えます。

## 2. GitHubの設定

リポジトリのSettings → Secrets and variables → Actionsで登録します。

| 種類 | 名前 | 値 |
| --- | --- | --- |
| Secret | `AIRI_WEB_CLOUDFLARE_API_TOKEN` | 1-4のWorkersのAPIトークン |
| Secret | `AIRI_WEB_CLOUDFLARE_ACCOUNT_ID` | アカウントID |
| Secret | `AIRI_WEB_S3_ENDPOINT` | 1-3のS3エンドポイント |
| Secret | `AIRI_WEB_S3_ACCESS_KEY_ID` | 1-3のアクセスキーID |
| Secret | `AIRI_WEB_S3_SECRET_ACCESS_KEY` | 1-3のシークレット |
| Variable | `AIRI_WEB_ASSETS_PUBLIC_BASE` | 1-1のR2公開URL |
| Variable | `AIRI_WEB_WORKER_NAME` | Worker名（例：`airi-personal`）。設定するとデプロイが有効になる |

設定後、Actionsの「Personal web deploy」を手動実行します。以降は`develop`へのpushごとに更新されます。

## 3. 独自ドメインと本人限定

1. Workers & Pages → 作ったWorker → Settings → Domains & Routesで独自ドメインを追加します。
2. Zero Trust → Access → Applicationsで、そのドメイン全体に本人のメールアドレスだけを許可するアプリを作ります。
   ホーム画面のアプリはSafariと保存領域が分かれるため、初回はホーム画面のアプリの中で一度ログインします。セッションの長さはAccessの設定で決まります。

## 4. Metrodorosにブラウザ版のOriginを許可する

ブラウザ版からの記憶の通信は、MetrodorosのOrigin検査を通る必要があります。VMで`/data/config.json`の`allowedOrigins`にブラウザ版のOriginを追加し、サービスを再起動します（Metrodorosの`README.md`「サーバーの設定」）。

```json
{
  "allowedOrigins": ["https://<ブラウザ版のドメイン>"]
}
```

既存のキーがある場合は、そのキーを残して`allowedOrigins`だけを足します。

スマホ用には、デスクトップとは別のクライアントを同じ利用者に追加します（Metrodorosの`docs/gcp-deploy-guide.md` 4.4）。端末を失くしたときに、そのクライアントだけを止められます。`--user-id`にデスクトップと同じ値、`--character-id`に使うキャラクターを指定します。

## 5. iPhoneでの設定

1. Safariでブラウザ版を開き、共有 → 「ホーム画面に追加」を選びます。
2. ホーム画面のAIRIを開き、設定でLLMプロバイダーのAPIキーを入れます。設定は端末ごとに保存され、PCの設定は引き継がれません。
3. 設定 → 記憶で、接続先アドレスにMetrodorosの公開URLを入れ、「接続トークンを暗号化してこの端末に保存」をONにしてから、4のトークンで接続します。
   次回からは開くたびに自動で接続します。OFFにすると保存したトークンを消します。サーバー側でトークンが無効になるわけではありません。
4. Live2DのモデルはZIPをiPhoneのファイルに置き、設定のモデル選択から読み込みます。

## 声について

Irodori-TTSはPCの`127.0.0.1:8088`で動いています。iPhoneから使うには、PCをつけたまま、HTTPSで外から届く道（Cloudflare Tunnelなど）とCORSの許可が要ります。
まずは文字だけ、またはクラウドの音声プロバイダーで始め、Irodoriは後から検討します。

## トークン保存の仕組み

- `packages/stage-ui/src/services/memory/web-credentials.ts`が、手動接続で確認できたトークンだけを保存します。
- 保存はユーザーがONにした場合だけです。AES-GCMの鍵は取り出し不可の`CryptoKey`としてIndexedDBに置き、インストールIDを追加データに使います。
- 起動時は保存した利用者・クライアント・ストア世代をサーバーが今も返すかを確かめてから接続します。認証の拒否や世代の変化では保存を消します。
- 同じOriginで動くスクリプトは鍵を使えるため、ページ内のコードからは守れません。保存データの持ち出しやバックアップからトークンが読まれるのを防ぐためのものです。自分の端末でだけONにしてください。
