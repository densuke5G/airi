# Muse × Metrodoros × AIRI 連携 全体設計・実装計画

作成日：2026-12-06（Asia/Tokyo）
状態：計画承認済み（Phase 1〜4 段階実装待ち）

## 1. 目的と背景

Metaの常駐型クラウドAIエージェント **Muse** の自律行動・予定やタイマー管理・向こうからの能動的な声かけと、ローカルWindows PC上の **AIRI**（Live2D / VRM表現 ＋ ローカル `Irodori-TTS` 音声合成 ＋ マイク・画面入力）を安全に統合する。

あわせて、特定クラウドサービス（Muse）への過度な依存（ロックイン）とローカルPCへの不正アクセスを防ぐため、これまでローカルループバック専用だった **Metrodoros** を「**クラウド上の記憶・統合会話履歴の正本 兼 Remote MCP / 中継サーバー**」へと進化させ、**GCP Compute Engine ＋ Cloudflare Tunnel** 上に配置する。

## 2. 設計決定サマリー（ADR）

| 論点 | 決定内容 | 採用理由 |
| --- | --- | --- |
| **3層役割分担** | **Muse**＝頭脳・自律行動・タイマー/予定・外出先チャット / **Metrodoros**＝記憶・人格・統合会話ログの正本 兼 MCP中継ハブ / **AIRI**＝身体（Live2D/VRM・ローカル `Irodori-TTS`・マイク/画面入出力・会議ミュート安全弁） | 頭脳を外部エージェントへ委ねつつ、人格・記憶・音声出力の正本を自前資産として手元に残すため。 |
| **ネットワークトポロジ** | 外部クラウド（GCP）に仲介サーバー（進化版Metrodoros）を置き、自宅PCのAIRIからは **外向き接続（Outbound HTTPS + SSE）** のみを行う | 自宅ルーターもGCP VMもインバウンドポート開放がゼロになり、インターネットから自宅PCへの侵入経路そのものをなくせるため。 |
| **ホスティングとHTTPS** | **GCP Compute Engine（`e2-micro`）＋ Cloudflare Tunnel（独自ドメイン）**。Google AI Pro特典（Google Developer Program 毎月 \$10 クレジット）を活用 | クレジット枠内で実質 \$0 で24時間稼働でき、Cloudflare側でTLS終端と管理画面保護（Cloudflare Access）を完結できるため。 |
| **脱ロックイン保証** | Metrodorosに公式 **`@modelcontextprotocol/sdk`** による Remote MCP（Streamable HTTP）を実装し、SQLite正本と `/v1/export` バックアップを維持する | 将来Muse以外のMCP対応エージェント（Claude等）へ乗り換えても、記憶・人格・AIRI発話連携をそのまま引き継げるため。 |
| **二刀流会話とログ同期** | PC前のテンポ重視のマイク会話・その場の画面質問はAIRI直接LLM、能動発話・タイマー・外出先チャットはMuseが担当し、双方の完了ターンをMetrodorosへ一元同期する | Museに外部からチャット入力する公式Inbound APIがない制約を補い、PC即答と自律行動の両立を図るため。 |
| **発話フォーマット** | **セリフ直送方式**：MuseがMCPでキャラ口調を取得して短いセリフ（200文字以内）＋表情タグ＋種別＋有効期限を送り、AIRIが `Irodori-TTS` で直接喋る | AIRI側でのLLM再生成を省いて低遅延かつ二重課金なしにするため。 |
| **ローカル画面共有** | AIRIで本人が明示選択しONにしている **単一アプリウィンドウ（`window:` のみ）** を、Museの `shared_window_capture` 呼び出し時だけオンデマンド取得して返し、クラウドのディスクには保存しない | 自律チェックで画面を読ませつつ、デスクトップ全体の誤送信やクラウドへの画像蓄積を構造的に防ぐため。 |
| **Zenoの扱い** | 予定・タスク・タイマー管理はMuseへ集約してローカルZeno常駐は外し、「会議ミュート・会話中割り込み防止」安全弁だけをAIRI本体に独立保持する | 常駐プロセスを減らしつつ、会議中や会話中に突然音が出る事故を確実に防ぐため。 |

## 3. 全体構成図と通信シーケンス

### システム構成図

```mermaid
flowchart LR
  subgraph MetaCloud["Meta Cloud (Secure VM)"]
    Muse["Meta Muse Agent (自律行動・タイマー・スマホ会話)"]
  end

  subgraph Cloudflare["Cloudflare Edge"]
    CF["Cloudflare TLS + Access (https://bridge.example.com)"]
  end

  subgraph GCP["GCP Compute Engine (AI Pro クレジット枠内)"]
    CFD["cloudflared (外向きトンネル)"]
    Metro["進化版 Metrodoros (127.0.0.1:47831 待受 / SQLite + MCP)"]
    CFD --> Metro
  end

  subgraph HomePC["自宅 Windows PC (受信ポート開放ゼロ)"]
    AIRI["AIRI Desktop (Live2D + 会議ミュート + ウィンドウ共有UI)"]
    Irodori["Irodori-TTS (127.0.0.1:8088)"]
    DirectLLM["会話用 LLM API (PC前のマイク即答用)"]
    AIRI --> Irodori
    AIRI --> DirectLLM
  end

  Muse -- "HTTPS: Remote MCP (/mcp) OAuth 2.1 / Bearer" --> CF
  CF -- "Tunnel" --> CFD
  AIRI -- "Outbound HTTPS + SSE (/v1/bridge/stream 等)" --> CF
```

### 能動発話・オンデマンド画面チェック・会議ミュートのシーケンス

```mermaid
sequenceDiagram
  participant Muse as Meta Muse (Cloud)
  participant Metro as Metrodoros (GCP)
  participant AIRI as AIRI Desktop (Local PC)
  participant TTS as Irodori-TTS (Local)

  AIRI->>Metro: GET /v1/bridge/stream (Outbound SSE 常時接続 + ホスト状態通知)
  Note over Muse: 定期チェックまたはタイマー発火
  Muse->>Metro: MCP tools/call: shared_window_capture()
  Metro-->>AIRI: SSE event: capture_window_request (requestId)
  alt AIRIで対象アプリウィンドウの共有がON
    AIRI->>Metro: POST /v1/bridge/window-frame (WebP 250KB以下・メモリ一時保持)
    Metro-->>Muse: MCP ImageContent (即時返却後にメモリ破棄)
  else 共有OFF
    AIRI->>Metro: POST /v1/bridge/window-frame (shared: false)
    Metro-->>Muse: shared: false
  end
  Muse->>Metro: MCP tools/call: airi_speak(text, emotion, kind, ttl_seconds)
  Metro-->>AIRI: SSE event: speak_delivery (deliveryId, text, emotion)
  alt 会議ミュートOFF かつ 会話中ではない
    AIRI->>TTS: POST /v1/audio/speech (セリフ音声合成)
    TTS-->>AIRI: WAV再生 + Live2D表情/口パク + チャット欄表示
    AIRI->>Metro: POST /v1/bridge/deliveries/:id/ack (outcome: spoken)
  else 会議ミュートON または 読み上げミュートON
    AIRI->>AIRI: 音声合成せずチャット欄に文字のみ追加
    AIRI->>Metro: POST /v1/bridge/deliveries/:id/ack (outcome: displayed_only)
  end
```

## 4. セキュリティ境界と権限マトリクス

### クライアント別権限分離

| クライアント | 認証方式 | 付与する権限スコープ | 拒否する権限（構造的に不可） |
| --- | --- | --- | --- |
| **Meta Muse** | OAuth 2.1（Authorization Code + PKCE `S256`）または Bearer | `bridge:muse`, `identity:read`, `context:read`, `memory:read`, `memory:write`, `events:write` | `bridge:airi`, `identity:admin`, `llm:manage`, `jobs:manage`, `data:import`, `data:export` |
| **AIRI Desktop** | Bearerトークン（Electron `safeStorage` でOS暗号化保存） | `bridge:airi`, `identity:read`, `identity:write`, `context:read`, `session:write`, `events:write`, `observations:write`, `outputs:write`, `changes:read`, `changes:ack` | `identity:admin`, `bridge:muse` |
| **管理画面（`/` Viewer）** | Cloudflare Access（本人メール認証等）＋ 管理用クライアント | 記憶の閲覧・訂正・エクスポート管理 | 未認証アクセス全般 |

### ローカルPC側で構造的に不可能な操作

1. AIRIのSSEブリッジ受信処理は **「固定スキーマの200文字以内のテキスト再生」** と **「ユーザーがUIで選択・ONにしている単一 `window:` ソースの静止画1枚返却」** 以外のアクションを持たない。
2. ファイル読み書き、シェルコマンド実行、URLの自動起動、デスクトップ全体（`screen:`）の無断キャプチャはプロトコル上も実装上も受け付けない。
3. 共有ウィンドウがOFFのときは、クラウドから要求が来ても撮影APIを呼び出す前に `shared: false` で即応答する。

## 5. フェーズ別ロードマップと実装指示書

各フェーズは単独でテスト・検証が完了してから次フェーズへ進む。各実装指示書はそのまま開発作業やコーディングエージェントへのタスク指示として使える粒度で記述している。

| フェーズ | 対象リポジトリ | 内容 | 実装指示書 |
| --- | --- | --- | --- |
| **Phase 1** | `metrodoros` | DB拡張（`0009`）、OAuth 2.1、公式 `@modelcontextprotocol/sdk` による `/mcp` 6ツール、SSEブローカー実装 | [phase-1-metrodoros-mcp-bridge.md](./phase-1-metrodoros-mcp-bridge.md) |
| **Phase 2** | `airi` | リモートMetrodoros接続対応、Museセリフ直送再生（`Irodori-TTS` 連携）、Zeno非依存の会議ミュートボタン、二刀流ログ同期 | [phase-2-airi-speech-mute-sync.md](./phase-2-airi-speech-mute-sync.md) |
| **Phase 3** | `airi` | アプリウィンドウ単位の共有選択UI、ステージ上の共有中常時バッジ、オンデマンド1枚WebP返却の実装 | [phase-3-window-share.md](./phase-3-window-share.md) |
| **Phase 4** | `metrodoros` / 運用 | `Dockerfile`・GCP用 `docker-compose`・ローカル退避スクリプト・CI/CD（GitHub Actions ＋ GHCR ＋ GCP OIDC）構築、Meta Muse実機接続確認 | [phase-4-gcp-cloudflare-deploy.md](./phase-4-gcp-cloudflare-deploy.md) |
