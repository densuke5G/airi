# Phase 1 実装指示書：Metrodoros の Remote MCP / OAuth 2.1 / SSE 中継ハブ化

対象リポジトリ：`C:\Users\danie\AI\metrodoros`
全体計画：[README.md](./README.md)
前提：既存 schema 8 までが動作・テスト通過していること。このフェーズでは `airi` リポジトリは変更しない。

---

## 1. このフェーズのゴール

ローカル専用だった Metrodoros を、クラウド（GCP ＋ Cloudflare Tunnel）上でも安全に動かせる **「記憶・履歴の正本 兼 Remote MCP / AIRI中継ハブ」** へ拡張する。

1. 公式 `@modelcontextprotocol/sdk` を導入し、`/mcp`（Streamable HTTP）で Muse 向けの6ツールを公開する。
2. Meta Muse の Remote MCP 接続仕様に対応した **OAuth 2.1（Authorization Code + PKCE `S256` + Dynamic Client Registration）** と既存の静的 Bearer 認証を両立させる。
3. ローカルの AIRI から外向き SSE で接続できる `/v1/bridge/*` エンドポイントとメモリ上ブローカー（`BridgeBroker`）を実装する。
4. オンデマンド画面キャプチャ画像は **メモリ上でのみ受け渡し** し、SQLite やディスクへ一切書き込まない。

---

## 2. 事前確認ファイル

実装前に必ず以下を読み、既存のエラー形式・認証・DBディスパッチ・型定義の流儀に合わせること。

- [package.json](file:///c:/Users/danie/AI/metrodoros/package.json)（Node `24.19.x`, `pnpm@10.18.3`, スクリプト群）
- [apps/server/src/ports/runtime.ts](file:///c:/Users/danie/AI/metrodoros/apps/server/src/ports/runtime.ts)
- [apps/server/src/bootstrap/config.ts](file:///c:/Users/danie/AI/metrodoros/apps/server/src/bootstrap/config.ts)
- [apps/server/src/bootstrap/cli.ts](file:///c:/Users/danie/AI/metrodoros/apps/server/src/bootstrap/cli.ts)
- [apps/server/src/http/app.ts](file:///c:/Users/danie/AI/metrodoros/apps/server/src/http/app.ts)
- [apps/server/src/http/security.ts](file:///c:/Users/danie/AI/metrodoros/apps/server/src/http/security.ts)
- [apps/server/src/http/invalidation-sync.ts](file:///c:/Users/danie/AI/metrodoros/apps/server/src/http/invalidation-sync.ts)（長時間接続のabort/keepalive実装参考）
- [apps/server/src/infrastructure/sqlite/migrate.ts](file:///c:/Users/danie/AI/metrodoros/apps/server/src/infrastructure/sqlite/migrate.ts)
- [packages/contracts/src/identity.ts](file:///c:/Users/danie/AI/metrodoros/packages/contracts/src/identity.ts)
- [packages/client/src/index.ts](file:///c:/Users/danie/AI/metrodoros/packages/client/src/index.ts)

---

## 3. 変更・新規作成ファイル一覧と実装仕様

### 3.1 依存追加

- **`[MODIFY] package.json`**
  - `@modelcontextprotocol/sdk` を `dependencies` に追加する。
  - `zod` 等 SDK が要求する peer/ランタイム依存を確認し、ワークスペース解決が通る状態を維持する。

### 3.2 スキーマ・マイグレーション（schema 9）

- **`[NEW] migrations/0009-muse-bridge.sql`**
  - 以下の5テーブルを追加する（画像バイナリ用テーブルは作成しない）。
  - `bridge_deliveries`:
    - `delivery_id TEXT PRIMARY KEY` (UUID v4)
    - `user_id TEXT NOT NULL`, `client_id TEXT NOT NULL`, `character_id TEXT NOT NULL`
    - `kind TEXT NOT NULL` (`'proactive' | 'reminder' | 'timer' | 'reply'`)
    - `text TEXT NOT NULL`
    - `emotion TEXT NOT NULL`
    - `expires_at TEXT NOT NULL` (ISO-8601 UTC)
    - `state TEXT NOT NULL` (`'pending' | 'claimed' | 'settled' | 'expired'`)
    - `outcome TEXT` (`'spoken' | 'displayed_only' | 'suppressed' | 'expired' | NULL`)
    - `created_at TEXT NOT NULL`, `updated_at TEXT NOT NULL`
    - インデックス：`(user_id, state, expires_at, created_at)`
  - `bridge_turns`:
    - `turn_id TEXT PRIMARY KEY` (UUID v4)
    - `user_id TEXT NOT NULL`, `character_id TEXT NOT NULL`
    - `source TEXT NOT NULL` (`'muse' | 'airi'`)
    - `role TEXT NOT NULL` (`'user' | 'assistant'`)
    - `content TEXT NOT NULL`
    - `created_at TEXT NOT NULL`
    - インデックス：`(user_id, character_id, created_at DESC)`
  - `oauth_clients`:
    - `client_id TEXT PRIMARY KEY`, `user_id TEXT NOT NULL`, `principal_client_id TEXT NOT NULL`
    - `client_name TEXT NOT NULL`, `redirect_uris_json TEXT NOT NULL`
    - `allowed_scopes_json TEXT NOT NULL`, `created_at TEXT NOT NULL`
  - `oauth_codes`:
    - `code_hash TEXT PRIMARY KEY`, `oauth_client_id TEXT NOT NULL`, `user_id TEXT NOT NULL`, `principal_client_id TEXT NOT NULL`
    - `redirect_uri TEXT NOT NULL`, `code_challenge TEXT NOT NULL`, `code_challenge_method TEXT NOT NULL` (`'S256'` のみ)
    - `scopes_json TEXT NOT NULL`, `expires_at TEXT NOT NULL`, `consumed_at TEXT`
  - `oauth_access_tokens`:
    - `token_hash TEXT PRIMARY KEY`, `oauth_client_id TEXT NOT NULL`, `user_id TEXT NOT NULL`, `principal_client_id TEXT NOT NULL`
    - `scopes_json TEXT NOT NULL`, `expires_at TEXT NOT NULL`, `revoked_at TEXT`, `created_at TEXT NOT NULL`
- **`[MODIFY] apps/server/src/bootstrap/cli.ts` ＆ 関連マイグレーションコード**
  - `--target 9` をサポートし、新設権限 `'bridge:muse'` / `'bridge:airi'` を `setup` で付与できるようにする。

### 3.3 契約（Contracts）とクライアントタイムアウト調整

- **`[MODIFY] packages/contracts/src/identity.ts`** ＆ **`packages/contracts/src/index.ts`**
  - 権限文字列に `'bridge:muse'` と `'bridge:airi'` を追加し、新設 `bridge.ts` を再エクスポートする。
- **`[NEW] packages/contracts/src/bridge.ts`**
  - 以下を厳格な型として定義する：
    - `BridgeEmotion = 'neutral' | 'happy' | 'sad' | 'angry' | 'surprised' | 'think' | 'awkward'`
    - `BridgeSpeakKind = 'proactive' | 'reminder' | 'timer' | 'reply'`
    - `BridgeSpeakInput`：`character_id?: string`, `text: string`（1〜200 Unicode code points）, `emotion?: BridgeEmotion`, `kind?: BridgeSpeakKind`, `ttl_seconds?: number`（30〜86400、既定 600）
    - `BridgeDelivery` / `BridgeAckInput`（`outcome: 'spoken' | 'displayed_only' | 'suppressed' | 'expired'`）
    - `BridgeTurn` / `BridgeTurnWriteInput`（`source: 'muse' | 'airi'`, `role: 'user' | 'assistant'`, `content: string`, `character_id: string`）
    - `BridgeHostState`（`online: boolean`, `meeting_muted: boolean`, `speech_state: 'idle' | 'busy' | 'unknown'`, `shared_window_title: string | null`, `active_character_id: string | null`, `updated_at: string`）
    - `BridgeWindowFrameRequest` / `BridgeWindowFrameResponse`（`request_id`, `shared: boolean`, `mime_type?: 'image/webp' | 'image/jpeg'`, `data_base64?: string`, `window_title?: string`）
- **`[MODIFY] packages/client/src/index.ts`**
  - 接続先 `baseUrl` が `https:`（リモート接続）の場合の既定 `defaultBudgetMs` を `3500` ms に設定する（`http://127.0.0.1` 等ローカル時は既存の `900` ms を維持可能にする）。

### 3.4 リモート公開向け設定と Host 検証

- **`[MODIFY] apps/server/src/ports/runtime.ts`**
  - `Config` に `publicOrigin: string | null`（既定 `null`）を追加する。
- **`[MODIFY] apps/server/src/bootstrap/config.ts`**
  - `allowedKeys` に `'publicOrigin'` と OAuth 承認設定用のキー（または環境変数 `METRODOROS_PUBLIC_ORIGIN`, `METRODOROS_OAUTH_APPROVAL_SECRET` の読取）を追加する。`publicOrigin` は `https://` で始まり認証情報・パス・クエリを含まないオリジンのみ許可する。
- **`[MODIFY] apps/server/src/http/security.ts`**
  - Fastify のリッスン先（`127.0.0.1:47831`）は変えず、`validatePeer` で `config.publicOrigin` が設定されている場合のみ `new URL(config.publicOrigin).host` との一致も許可する。

### 3.5 メモリ内ブローカーと HTTP / OAuth / MCP エンドポイント

- **`[NEW] apps/server/src/application/bridge-broker.ts`**
  - `BridgeBroker` クラスを実装する（すべてメモリ管理、ディスク書き出しなし）：
    - ユーザー単位のアクティブ SSE 接続管理と `15000ms` ごとの `: keepalive\n\n` 送信。
    - `hostState` の保持とSSE切断時の `online: false, shared_window_title: null` リセット。
    - `publishSpeakDelivery(userId, delivery)`：接続中SSEへ `event: speak_delivery` を即座に送信。
    - `requestWindowCapture(userId, timeoutMs = 15000)`：1回限りの `requestId` を発行し、SSEへ `event: capture_window_request` を送信してPromise待機。`/v1/bridge/window-frame` が呼ばれた瞬間に待機を解決し、**メモリ参照を即時解放**する。SSE未接続なら即座に `{ shared: false, reason: 'airi_offline' }` を返す。
- **`[NEW] apps/server/src/http/oauth.ts`**
  - Meta Muse が Remote MCP 接続時に参照する OAuth 2.1 + PKCE エンドポイントを実装する：
    - `GET /.well-known/oauth-protected-resource`
    - `GET /.well-known/oauth-authorization-server`
    - `POST /oauth/register`（Dynamic Client Registration：HTTPSリダイレクトURIのみ許可、クライアント作成にはオーナー確認用シークレットまたは事前許可ルールを設ける）
    - `GET /oauth/authorize` ＆ `POST /oauth/authorize`（シンプルなHTML同意画面＋オーナーパスコード検証。発行可能なスコープ上限を `['bridge:muse', 'identity:read', 'context:read', 'memory:read', 'memory:write', 'events:write']` に厳格固定し、管理系権限は絶対に発行しない）
    - `POST /oauth/token`（PKCE `S256` 検証必須。`code` はワンタイム消費。アクセストークンは `oauth_access_tokens` に SHA-256 ハッシュのみ保存）
  - 既存の認証ミドルウェア（`apps/server/src/http/security.ts` / `app.ts`）で `oauth_access_tokens` 由来の Bearer トークンも `Principal` として解決できるようにする。
- **`[NEW] apps/server/src/http/bridge.ts`**
  - すべて `bridge:airi` 権限必須：
    - `GET /v1/bridge/stream`：SSEストリーム開始。接続直後に有効期限内（`expires_at > now`）かつ未決済（`state = 'pending'`）の `bridge_deliveries` を古い順に配信し、以降はリアルタイム配信と `keepalive` を維持する。
    - `POST /v1/bridge/host-state`：`BridgeHostState` 更新。
    - `POST /v1/bridge/deliveries/:id/ack`：`outcome` を記録し、`spoken` または `displayed_only` の場合は `bridge_turns` にアシスタント発話として自動保存する。
    - `POST /v1/bridge/window-frame`：`request_id`, `shared`, `mime_type`, `data_base64`（デコード後上限 `307200` bytes ＝ 300KB、`image/webp` または `image/jpeg` のみ）を検証して `BridgeBroker` に引き渡す。
    - `POST /v1/bridge/turns` ＆ `GET /v1/bridge/turns`：統合チャットログの保存・取得。
- **`[NEW] apps/server/src/http/mcp.ts`**
  - `@modelcontextprotocol/sdk` の `McpServer` と `StreamableHTTPServerTransport` を使用して `/mcp` を登録する（`bridge:muse` 権限必須）。
  - 以下の6ツールを登録する（各ツールに正確な JSON Schema / Zod 検証と `annotations` を付与）：
    1. `persona_get`（`readOnlyHint: true`）：対象キャラ（省略時はアクティブキャラ）の `ProfileBody`（名前・一人称・口調・背景・価値観）と現在の `BridgeHostState`（オンライン・ミュート・共有中ウィンドウ名）を返す。
    2. `memory_recall`（`readOnlyHint: true`）：クエリ文字列と `character_id` で既存の長期記憶・要約想起ロジックを呼び出して返す。
    3. `memory_record`（`destructiveHint: false`）：Muse側で合意した予定・約束・記憶を既存の記憶/イベント書き込みロジックで保存し、`bridge_turns` にも必要に応じ記録する。
    4. `conversation_recent`（`readOnlyHint: true`）：`bridge_turns` から `source`（`airi` / `muse`）付きの直近会話を新しい順（返却時は時系列昇順）で返す。
    5. `airi_speak`（`destructiveHint: false`）：`BridgeSpeakInput` を検証して `bridge_deliveries` に保存し、`BridgeBroker` 経由でリアルタイム配信を試みる（オフラインでもTTL内なら待機キューに残り、`queued: true` を返す）。
    6. `shared_window_capture`（`readOnlyHint: true`）：`BridgeBroker.requestWindowCapture` を呼び、共有ONなら MCP 標準の `ImageContent`（`type: 'image'`, `data`, `mimeType`）＋メタテキストを返し、共有OFF/オフラインならエラーにせず `{ shared: false, reason }` のテキストを返す。
- **`[MODIFY] apps/server/src/http/app.ts`**
  - 上記の `oauth` / `bridge` / `mcp` ルートと OAuth トークン認証フォールバックを組み込む。`bodyLimit` は `/v1/bridge/window-frame` 向けに適切（例：`524288` bytes）かつ他ルートへ不要な拡大をしない構成にする。

---

## 4. 受入条件と禁止事項

1. **権限分離の厳守**：`bridge:muse` スコープのトークン（OAuth/Bearer問わず）で `/v1/clients`, `/v1/jobs`, `/v1/llm-profiles`, `/v1/import`, `/v1/export` 等を呼んだ場合、確実に `403 FORBIDDEN` になること。
2. **秘密情報の保護**：OAuth認可コード、アクセストークン平文、オーナーパスコードはログおよびレスポンスに含めないこと。DBにはハッシュのみ保存すること。
3. **画像の非永続化**：`shared_window_capture` 実行後、SQLiteファイルおよびデータディレクトリ内に画像データやBase64文字列が一切書き込まれないこと。
4. **TTLの厳守**：`expires_at` を過ぎた `bridge_deliveries` は SSE 再接続時にも配信せず、`expired` 扱いとすること。
5. **既存回帰の維持**：既存の schema 8 テストおよびローカルループバック動作を壊さないこと。

---

## 5. 検証コマンド

実装完了後、以下のコマンドをすべて実行し、終了コード 0 を確認する：

```powershell
pnpm --dir C:\Users\danie\AI\metrodoros format:check
pnpm --dir C:\Users\danie\AI\metrodoros typecheck
pnpm --dir C:\Users\danie\AI\metrodoros lint
pnpm --dir C:\Users\danie\AI\metrodoros test
pnpm --dir C:\Users\danie\AI\metrodoros build
```

あわせて新規追加した結合テストで以下を実HTTPレベルで検証する：
- OAuth 2.1 DCR → PKCE `S256` 認可コード発行 → トークン交換 → `/mcp` 接続の一連フロー
- `airi_speak` → SSE `speak_delivery` 受信 → `/ack` → `conversation_recent` に反映されるフロー
- `shared_window_capture` の共有ON時の `ImageContent` 返却と、共有OFF・タイムアウト時の安全応答
- `bridge:muse` トークンによる管理API呼び出しの `403` 拒否
