# Phase 4 実装・構築指示書：GCP ＋ Cloudflare Tunnel デプロイ ＆ Meta Muse 実機接続

対象リポジトリ：`C:\Users\danie\AI\metrodoros`（デプロイ定義追加）およびクラウド環境（GCP / Cloudflare / Meta Muse）
全体計画：[README.md](./README.md)
前提：[Phase 1](./phase-1-metrodoros-mcp-bridge.md)〜[Phase 3](./phase-3-window-share.md) の実装・自動テストがすべて完了していること。

---

## 1. このフェーズのゴール

進化版 Metrodoros を **GCP Compute Engine（Google AI Pro 特典の毎月 \$10 クレジット枠内＝実質 \$0）＋ Cloudflare Tunnel（独自ドメイン）** に安全にデプロイし、自宅 PC の AIRI と Meta Muse を接続して全機能（能動発話・会議ミュート・二刀流ログ同期・アプリ単位画面共有）を実機確認する。

---

## 2. リポジトリへ追加するデプロイ関連ファイル（`C:\Users\danie\AI\metrodoros`）

1. **`[NEW] Dockerfile`**
   - ベースイメージ：Node `24.19.x` slim 系。
   - `better-sqlite3` のネイティブビルドに必要なビルドツールをビルダー段のみに入れ、ランタイム段は最小構成＋非 root ユーザーで実行する。
   - データ保存先：`METRODOROS_DATA_DIR=/data`（永続ボリュームマウント対象）。
2. **`[NEW] deploy/gcp/docker-compose.gcp.yaml`**
   - `metrodoros` コンテナ（ホストへのポート公開なし、または `127.0.0.1:47831` 限定、`/data` 永続ボリュームマウント、ヘルスチェック `/health/ready`）。
   - `cloudflared` コンテナ（`tunnel --no-autoupdate run`、環境変数 `CLOUDFLARE_TUNNEL_TOKEN` を `.env` から注入、`metrodoros` と同一ネットワークで `http://metrodoros:47831` またはループバックへ転送）。
   - 秘密情報（`.env`, `CLOUDFLARE_TUNNEL_TOKEN`, `METRODOROS_LLM_API_KEY`, `METRODOROS_OAUTH_APPROVAL_SECRET`）は Git 管理外（`.gitignore` 対象）とする。
3. **`[NEW] deploy/gcp/deploy-on-vm.sh`**
   - VM 側で実行する安全なローリング更新スクリプト（CI/CD からも手動実行からも利用）。
   - 更新前に現在の SQLite ファイルをタイムスタンプ付きで `/data/backups/` へ退避し、直前の起動済みイメージタグを記録する。
   - `docker compose -f deploy/gcp/docker-compose.gcp.yaml pull` で新イメージを取得する。
   - 明示的に `--migrate` が指定された場合のみ、起動前の一時コンテナで `pnpm run migrate --target 9` を実行する（Metrodoros の「通常起動で自動移行しない」原則を維持）。
   - `docker compose up -d metrodoros` を実行し、`http://127.0.0.1:47831/health/ready` が `200` を返すまで最大 30 秒待機する。失敗時は直前のイメージタグへ自動ロールバックする。
4. **`[NEW] .github/workflows/deploy-gcp.yml`**
   - 既存 CI（[ci.yml](file:///c:/Users/danie/AI/metrodoros/.github/workflows/ci.yml)）とは別に、Docker ビルド検証・GHCR 公開・GCP VM デプロイを担う CD ワークフロー。
   - トリガー：`v*` タグのプッシュ（例：`v0.2.0`）および手動 `workflow_dispatch`（`run_migrate` 真偽値入力付き）。`pull_request` / 通常 `push` では Docker ビルドが壊れていないか検証（`push: false`）のみ行える構成にする。
   - GitHub Environment `production`（手動承認や保護ルールを設定可能）に紐付けて実行する。
5. **`[NEW] scripts/backup-remote-metrodoros.ps1`**
   - 自宅 Windows PC からクラウド上の Metrodoros の `/v1/export` エンドポイントを叩き、JSON/アーカイブ形式で記憶・会話正本を手元 PC へ日次退避する PowerShell スクリプト（脱ロックイン保険）。
6. **`[NEW] docs/gcp-deploy-guide.md`**
   - 下記の GCP / Cloudflare / CI/CD / Meta Muse 設定と運用保守手順をまとめたドキュメント。

---

## 3. インフラ構築・接続手順（作業チェックリスト）

### Step 1：GCP クレジットと小型 VM の準備

1. **Google AI Pro クレジット有効化**：Google AI Studio / Google Developer Program で毎月 \$10 USD のクレジットを請求先アカウントへ紐付け、**月 \$5 / \$9 / \$10 の予算アラート**を設定する。
2. **Compute Engine VM 作成**：
   - マシンタイプ：`e2-micro`（vCPU 共有 2 / メモリ 1GB ＋ スワップ設定推奨）
   - ブートディスク：30GB 標準永続ディスク（または SSD 最小容量。予算内に収まる構成を選択）
   - リージョン：コスト重視なら米国無料枠対象リージョン、応答速度重視なら `asia-northeast1`（東京・月 \$6〜\$7 程度で \$10 枠内）
   - **VPC ファイアウォール**：HTTP（80）/ HTTPS（443）/ 47831 の外部インバウンドをすべて遮断する（SSH は GCP コンソール / IAP トンネル経由のみ使用）。

### Step 2：Cloudflare Tunnel と Cloudflare Access 設定

1. Cloudflare Zero Trust ダッシュボードで新規 Tunnel を作成し、独自ドメインのサブドメイン（例：`https://bridge.<yourdomain>`）をコンテナ内の `http://metrodoros:47831` へルーティングする。
2. **管理画面（Viewer）の保護**：
   - Cloudflare Access の Application を作成し、パス `/`（および管理UI資産）に対して本人メールアドレスでのワンタイム認証（または Google Login）を必須にする。
   - `/mcp`, `/oauth/*`, `/.well-known/*`, `/v1/*` はそれぞれ OAuth 2.1 / Bearer トークン認証で保護されるため、Access のバイパスルールまたは別サブパス設定で API クライアント通信を妨げないようにする。

### Step 3：サーバー起動とクライアント分離発行

VM 上で初回マイグレーションと2種類のクライアント発行を行う（**同じ `--user-id` を指定して同一ユーザーのデータを共有させる**）：

1. DB 移行（`--target 9`）を実行する。
2. **AIRI Desktop 用クライアント** を発行する（権限：`bridge:airi`, `identity:read`, `identity:write`, `context:read`, `session:write`, `events:write`, `observations:write`, `outputs:write`, `changes:read`, `changes:ack`）。
3. **Muse 用（OAuth 紐付け元 / 予備 Bearer）クライアント** を発行する（権限：`bridge:muse`, `identity:read`, `context:read`, `memory:read`, `memory:write`, `events:write` のみ）。
4. Docker Compose で `metrodoros` と `cloudflared` を起動し、`https://bridge.<yourdomain>/health/ready` が `200 OK` を返すことを確認する。

### Step 4：AIRI デスクトップ側の接続設定

1. 自宅 Windows PC で `C:\Users\danie\AI\airi`（および `Irodori-TTS`）を起動する。
2. AIRI の「設定 → モジュール → 記憶 / Muse Bridge」の接続先アドレスに `https://bridge.<yourdomain>` を入力し、Step 3 で発行した **AIRI 用トークン** で接続確認する。
3. キャラクター（AIRIカード）と「通常ワールド（普段の会話用）」を紐付ける。

### Step 5：Meta Muse 側の Remote MCP 接続とプロンプト設定

1. Meta Muse の「Settings → Connectors → Add custom connector」（またはチャット指示）で、以下を登録する：
   - **Transport**：Remote Streamable HTTP
   - **URL**：`https://bridge.<yourdomain>/mcp`
   - **Auth**：OAuth 2.1（表示された承認画面で Step 2/3 で設定したオーナー承認コードを入力）
2. Muse に以下の基本運用ルール（Custom Instructions / メモリ）を伝えておく：
   - 「PC の AIRI を通じて私に話しかけたい時は、まず `persona_get` で口調・一人称・オンライン状態を確認し、`airi_speak` に 200 文字以内の自然なセリフと `emotion` を渡すこと」
   - 「PC での直近の会話を知りたい時は `conversation_recent` や `memory_recall` を参照すること」
   - 「私が画面共有を ON にしている時だけ、定期チェックや質問時に `shared_window_capture` で画面を見て良い。`shared: false` なら触れないこと」

---

## 4. CI/CD パイプライン設計と対話セットアップ手順（GitHub Actions ＋ GHCR ＋ GCP OIDC）

今後の MCP ツール追加やバグ修正を安全かつ実践的な CI/CD の学習も兼ねて反映できるよう、**既存の GitHub Actions CI（[ci.yml](file:///c:/Users/danie/AI/metrodoros/.github/workflows/ci.yml)）を土台にした CD パイプライン**を構築する。

### 4.1 パイプライン全体フロー

```mermaid
flowchart LR
  Push["コード Push / PR"] --> CI["既存 CI (.github/workflows/ci.yml) + Docker ビルド検証"]
  CI --> Tag["v* タグ Push または 手動 workflow_dispatch"]
  Tag --> Approval["GitHub Environment: production 承認"]
  Approval --> GHCR["Docker ビルド & ghcr.io へ Push (タグ + SHA固定)"]
  GHCR --> OIDC["GCP Workload Identity Federation (鍵ファイル不要の OIDC 認証)"]
  OIDC --> IAP["IAP トンネル経由 SSH (ポート22番を外部開放しない)"]
  IAP --> Script["deploy-on-vm.sh (SQLite退避 -> pull -> up -> /health/ready確認)"]
  Script -- "ヘルスチェック失敗" --> Rollback["直前のイメージタグへ自動ロールバック"]
```

### 4.2 セキュリティ設計のポイント（学習・実務ベストプラクティス）

1. **静的サービスアカウントキー（JSON鍵）を作らない**：GCP の Workload Identity Federation（OIDC）を使い、GitHub Actions が実行する瞬間だけ有効期間 1 時間以内の一時トークンを発行させる。リポジトリ Secrets に長期秘密鍵を残さない。
2. **SSH ポート（22番）も開放しない**：GCP Compute Engine へのログインには `gcloud compute ssh --tunnel-through-iap` を使用し、VPC ファイアウォールの外部受信はすべて遮断したまま保つ。
3. **最小権限 IAM**：デプロイ用サービスアカウントには以下のみを付与し、`Editor` や `Owner` は付けない：
   - `roles/iap.tunnelResourceAccessor`（IAP SSH トンネル利用）
   - `roles/compute.osLogin` または対象 VM インスタンス限定の `roles/compute.instanceAdmin.v1`（IAP 経由コマンド実行）
   - `roles/compute.viewer`（VM 名・ゾーン解決用）
4. **SQLite 保護と自動ロールバック**：コンテナ差し替え前に `/data/backups/` へ SQLite を退避し、マイグレーションは `workflow_dispatch` で明示指定した時かスキーマ変更リリース時だけ実行する。起動後の `/health/ready` チェックが落ちたら旧タグへ即座に戻す。

### 4.3 完成後にユーザーと対話しながら進めるセットアップ手順

実装完了後、以下のステップを1つずつ確認しながら実環境へ設定する：

1. **GCP 側の OIDC（Workload Identity Federation）設定**
   - GCP プロジェクトで `iamcredentials.googleapis.com` と `iap.googleapis.com` API を有効化する。
   - Workload Identity Pool（例：`github-actions-pool`）と OIDC Provider（発行元 `https://token.actions.githubusercontent.com`、属性条件 `assertion.repository == '<owner>/Metrodoros'`）を作成する。
   - デプロイ用サービスアカウント（例：`metrodoros-deployer@<project>.iam.gserviceaccount.com`）を作成し、上記最小権限と対象リポジトリからの `roles/iam.workloadIdentityUser` を付与する。
2. **GitHub リポジトリ設定**
   - `Settings → Environments` で `production` 環境を作成し（任意で必須レビュアーに自分を設定）、デプロイ許可ブランチ/タグを制限する。
   - `Settings → Secrets and variables → Actions`（Variables）に、秘密ではない識別子のみ登録する：`GCP_PROJECT_ID`, `GCP_WORKLOAD_IDENTITY_PROVIDER`, `GCP_SERVICE_ACCOUNT`, `GCP_ZONE`, `GCP_VM_NAME`。
   - パッケージ公開設定：初回プッシュ後、GHCR のパッケージ可視性（Private の場合は VM 側に read 専用 PAT を 1 回だけ `docker login ghcr.io` しておく、または公開リポジトリ運用）を確認する。
3. **初回デプロイ疎通とロールバック演習**
   - `workflow_dispatch` から初回 CD を手動実行し、GitHub Actions ログで「OIDC 認証 → GHCR Push → IAP SSH → `/health/ready` 200 OK」を順に目視確認する。
   - 学習・安心確認として、わざと存在しない起動コマンドや不正設定でヘルスチェック失敗を発生させ、`deploy-on-vm.sh` が直前の健全イメージへ自動ロールバックして復旧する動きを1度体験する。

---

## 5. E2E 実機受入チェックリスト

Phase 4 の完了判定として、以下をすべて実機で確認する：

- [ ] **能動発話 ＋ `Irodori-TTS` 再生**：Muse に「1分後に休憩の声かけをして」と依頼し、1分後に AIRI のキャラが表情を変えて `Irodori-TTS` の声で喋ること。
- [ ] **会議ミュートの即時停止と抑止**：AIRI のコントロールアイランドで「会議ミュート」を ON にし、再生中の音声が即停止すること。その状態で Muse から `airi_speak` を呼んでも音が出ず、チャット欄の文字表示のみ（`displayed_only`）になること。
- [ ] **二刀流ログ同期**：PC 前の AIRI マイク（またはチャット欄）で直接 LLM と「今日はカレーを食べた」と会話した直後、スマホやブラウザー上の Muse に「さっき何食べたか覚えてる？」と聞き、`conversation_recent` 経由で正しく返答できること。
- [ ] **アプリ単位のオンデマンド画面共有**：AIRI でメモ帳やエディタを選んで「Muse共有ON」にし（ステージに共有中バッジが表示されること）、Muse に「今共有してるウィンドウを見てコメントして」と頼んで内容に応じた発話が AIRI から再生されること。
- [ ] **共有停止の即時反映**：バッジの「[停止]」を押した直後に Muse へ同じ依頼を出し、`shared: false` となって画面が見えなくなること。
- [ ] **TTL 動作**：AIRI を終了した状態で Muse に発話させ、有効期限（例：60秒）を過ぎてから AIRI を起動した時に古い発話が再生されないこと。
- [ ] **バックアップ確認**：`scripts/backup-remote-metrodoros.ps1` で手元 PC へ記憶・履歴エクスポートが保存できること。
- [ ] **CI/CD 自動反映確認**：GitHub Actions の `deploy-gcp.yml` を手動またはタグで実行し、GHCR 公開・OIDC 認証・IAP SSH 経由の VM 更新・`/health/ready` 200 OK が通り、自動ロールバック試験も期待通り動作すること。
