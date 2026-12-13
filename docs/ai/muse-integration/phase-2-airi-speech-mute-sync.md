# Phase 2 実装指示書：AIRI リモート接続・Muse直送発話・会議ミュート・二刀流ログ同期

対象リポジトリ：`C:\Users\danie\AI\airi`
全体計画：[README.md](./README.md)
前提：[Phase 1](./phase-1-metrodoros-mcp-bridge.md) が完了し、Metrodoros 側に `/v1/bridge/*` が実装されていること。

---

## 1. このフェーズのゴール

ローカルの Zeno 常駐プロセスに頼らず、AIRI デスクトップ単体でリモート Metrodoros（HTTPS）と常時外向き接続し、以下を完結させる：

1. **リモート Metrodoros 接続**：接続先が `https://...` の場合、ローカルの Node 子プロセス自動起動をスキップし、OS 暗号化済みトークンでリモート接続する。
2. **Muse セリフ直送再生（`Irodori-TTS` 連携）**：`/v1/bridge/stream`（SSE）で受け取った発話を、LLM 再生成なしで Live2D/VRM 表情適用＋ローカル `Irodori-TTS` 音声合成＋チャット欄表示する。
3. **Zeno 非依存の会議ミュート安全弁**：Zeno なしでもコントロールアイランドからワンクリックで「会議ミュート」を切り替えられ、ミュート中は音を出さず文字表示のみ（`displayed_only`）とする。
4. **二刀流チャットログ同期**：PC 前の AIRI 直接 LLM 会話の完了ターンを `/v1/bridge/turns` へ非同期同期し、Muse 側の `conversation_recent` から即座に参照できるようにする。

---

## 2. 事前確認ファイルと参照ルール

実装前に必ず以下を読むこと：

- ルート規則：[AGENTS.md](../../../AGENTS.md)
- 関連スキル：
  - [enforce-rules-for-typescript](../../../.agents/skills/enforce-rules-for-typescript/SKILL.md)
  - [enforce-rules-for-vitest](../../../.agents/skills/enforce-rules-for-vitest/SKILL.md)
  - [enforce-rules-for-unocss](../../../.agents/skills/enforce-rules-for-unocss/SKILL.md)
  - [eventa](../../../.agents/skills/eventa/SKILL.md)
  - [pinia](../../../.agents/skills/pinia/SKILL.md)
  - [packages/i18n/AGENTS.md](../../../packages/i18n/AGENTS.md)
- 既存コード：
  - [apps/stage-tamagotchi/src/main/services/airi/metrodoros/index.ts](../../../apps/stage-tamagotchi/src/main/services/airi/metrodoros/index.ts)
  - [apps/stage-tamagotchi/src/main/services/airi/metrodoros/desktop-startup.ts](../../../apps/stage-tamagotchi/src/main/services/airi/metrodoros/desktop-startup.ts)
  - [apps/stage-tamagotchi/src/main/services/airi/zeno.ts](../../../apps/stage-tamagotchi/src/main/services/airi/zeno.ts)（SSE購読・再接続・`EncryptedRecordStore` 利用パターンの参考）
  - [apps/stage-tamagotchi/src/main/index.ts](../../../apps/stage-tamagotchi/src/main/index.ts)
  - [apps/stage-tamagotchi/src/renderer/App.vue](../../../apps/stage-tamagotchi/src/renderer/App.vue)
  - [packages/stage-ui/src/stores/speech-output-control.ts](../../../packages/stage-ui/src/stores/speech-output-control.ts)
  - [packages/stage-ui/src/components/scenes/Stage.vue](../../../packages/stage-ui/src/components/scenes/Stage.vue)（`speakZeno`, `openTtsSession`, `Emotion` 連携箇所）
  - [apps/stage-tamagotchi/src/renderer/components/stage-islands/controls-island/index.vue](../../../apps/stage-tamagotchi/src/renderer/components/stage-islands/controls-island/index.vue)
  - [packages/stage-ui/src/stores/chat.ts](../../../packages/stage-ui/src/stores/chat.ts)

---

## 3. 変更・新規作成ファイル一覧と実装仕様

### 3.1 リモート Metrodoros 接続モード対応

- **`[MODIFY] apps/stage-tamagotchi/src/main/services/airi/metrodoros/desktop-startup.ts`** ＆ **`[MODIFY] apps/stage-tamagotchi/src/main/services/airi/metrodoros/index.ts`**
  - 接続先 `endpoint` がリモート `https://`（ループバック以外のHTTPSオリジン）であるかを判定するヘルパーを追加する。
  - リモート `https://` の場合は `autoStart` が設定されていてもローカルの `DesktopLauncher`（Node サーバー起動）をスキップし、`CredentialStore` に OS 暗号化保存されたトークンを使ってリモート接続する。
  - トークンや認証ヘッダーをログ・エラーメッセージ・Pinia 状態へ出さないこと。

### 3.2 Muse Bridge の Eventa 契約と Main プロセス常駐サービス

- **`[NEW] apps/stage-tamagotchi/src/shared/eventa/muse-bridge.ts`**
  - Main ⇄ Renderer 間の有限な Eventa IPC 契約を定義する：
    - `museBridgeCommand`（`snapshot`, `connect`, `disconnect`, `set-meeting-mute`, `set-speech-state`）
    - `museBridgeSnapshot`（`connected`, `endpoint`, `meetingMuted`, `lastError` — トークンや会話本文は含めない）
    - `museBridgeSpeak`（`deliveryId`, `characterId`, `kind`, `text`, `emotion`, `expiresAt` → 結果 `{ outcome: 'spoken' | 'displayed_only' | 'suppressed' | 'expired' }`）
    - `museBridgeStop`（会議ミュート時の即時発話停止）
    - `museBridgeSyncTurn`（`characterId`, `role`, `content`, `turnId`）
- **`[NEW] apps/stage-tamagotchi/src/main/services/airi/muse-bridge/index.ts`** ＆ **`[NEW] .../*.test.ts`**
  - `setupMuseBridgeService` を実装し、[apps/stage-tamagotchi/src/main/index.ts](../../../apps/stage-tamagotchi/src/main/index.ts) の `injeca` ライフサイクルへ登録する。
  - 機能要件：
    1. Outbound `GET /v1/bridge/stream`（SSE）へ `Authorization: Bearer <token>` で接続し、切断時は指数バックオフ（上限 30 秒）で自動再接続する。
    2. `speak_delivery` イベント受信時、`expiresAt <= Date.now()` なら再生せず `expired` で `/ack` する。有効なら `museBridgeSpeak` でアクティブ Stage ホストへ転送し、返却された `outcome` を `POST /v1/bridge/deliveries/:id/ack` へ送信する。
    3. 同一 `deliveryId` の重複配信を防ぐインメモリ処理済みセットを持つ。
    4. 会議ミュート状態やホストの `speech_state` 変化時に `POST /v1/bridge/host-state` を送信する。
    5. `museBridgeSyncTurn` を受け取ったら `POST /v1/bridge/turns` へ送信する（接続断時はアプリ本体を止めず、限定リトライまたは安全にログ記録）。
    6. SSE 受信データは厳格な Valibot スキーマで検証し、未知イベントや不正文字列を無視・破棄する。

### 3.3 Renderer ブリッジと直送型発話ホスト（`Irodori-TTS` 連携）

- **`[NEW] apps/stage-tamagotchi/src/renderer/bridges/muse-bridge.ts`** ＆ **`[MODIFY] apps/stage-tamagotchi/src/renderer/App.vue`**
  - Renderer 初期化時に `initializeMuseBridgeConnection` を呼び出し、Eventa ハンドラーと `useSpeechOutputControlStore` を接続する。
- **`[NEW] packages/stage-ui/src/services/muse/muse-speech-host.ts`** ＆ **`[MODIFY] packages/stage-ui/src/components/scenes/Stage.vue`**
  - `speakMuseDelivery`（LLM 再生成を挟まない直送再生）を実装する：
    1. `speechMuted` または `meetingMuted`（`useSpeechOutputControlStore().effectiveSpeechMuted`）が `true` の場合、音声合成を一切呼ばず、アクティブセッションのチャット履歴にアシスタントメッセージとして文字のみ追加し `{ outcome: 'displayed_only' }` を返す。
    2. 通常会話（LLM 生成中・マイク入力中・他TTS再生中）が `busy` の場合は、最大 `15000ms` まで完了を待機してから再生する。タイムアウトや `expiresAt` 超過時は `{ outcome: 'suppressed' }` / `'expired'` を返す。
    3. 再生可能な場合、`emotion`（`neutral`, `happy`, `sad`, `angry`, `surprised`, `think`, `awkward`）を既存の `Emotion` モーションへマッピングして適用し、`openTtsSession` 経由で `text` をそのままローカル `Irodori-TTS` で再生する。
    4. `useSpeechOutputControlStore` で会議ミュートが ON になった瞬間は再生中セッションを即時停止する。

### 3.4 Zeno 非依存の会議ミュート UI と二刀流ログ同期

- **`[MODIFY] apps/stage-tamagotchi/src/renderer/components/stage-islands/controls-island/index.vue`** ＆ **`[MODIFY] packages/i18n/src/locales/{en,ja}/stage.yaml`**
  - Zeno が接続されていなくても使える **「会議ミュート（能動発話の一時停止）」トグルボタン** をコントロールアイランドに追加する。
  - ボタン操作は `useSpeechOutputControlStore().setMeetingMuted` と `museBridgeCommand({ kind: 'set-meeting-mute', ... })` を連動させ、ON の状態が視覚的に一目で分かるアイコン・ツールチップにする。
  - Zeno が接続されているときは、ボタン操作で Zeno の会議中ミュート（`zenoCommand({ kind: 'mute', ... })`）も同じ値にする。Zeno のスナップショットは `meetingMuted` を Zeno の値で上書きする。Zeno に送らないと、トグルがすぐに元へ戻る。
  - `packages/i18n` のルールに従い、`en` と `ja` ロケールのみ編集する。
- **`[MODIFY] packages/stage-ui/src/stores/chat.ts`**
  - PC 前の直接 LLM 会話でユーザー送信とアシスタント応答が正常完了したタイミングで、現在アクティブなキャラクター ID とともに `museBridgeSyncTurn`（`source: 'airi'`）を非同期呼び出しする。
  - 同期失敗がローカルチャットの表示や次の会話ターンをブロックしないようにする。

---

## 4. 受入条件と禁止事項

1. **Zeno 非依存の動作**：Zeno サービスを一切起動しない状態でも、会議ミュートの切り替え・Muse 発話再生・抑止が完全に動作すること。
2. **LLM 二重呼び出しの禁止**：Muse からの `speak_delivery` 再生経路でチャット LLM プロバイダーを呼び出さないこと。
3. **コード規約の厳守**：`any` 型禁止、相対インポートへの `.ts` 拡張子付与禁止、Valibot による境界入力検証、Pinia store への秘密情報保存禁止。
4. **安全停止**：会議ミュート ON 時に再生中の Muse 音声が即座に停止し、後続の発話が音を出さないこと。

---

## 5. 検証コマンド

```powershell
pnpm --dir C:\Users\danie\AI\airi -F @proj-airi/stage-ui typecheck
pnpm --dir C:\Users\danie\AI\airi -F @proj-airi/stage-tamagotchi typecheck
pnpm --dir C:\Users\danie\AI\airi -F @proj-airi/stage-ui exec vitest run
pnpm --dir C:\Users\danie\AI\airi -F @proj-airi/stage-tamagotchi exec vitest run
pnpm --dir C:\Users\danie\AI\airi lint
```

あわせて単体・結合テストで以下を検証する：
- `desktop-startup.test.ts`：リモート `https://` 接続時に `startServer` が呼ばれないこと。
- `muse-bridge/index.test.ts`：SSE 受信 → 期限切れ判定 → `speak` → `/ack`、会議ミュート時の即時停止、不正イベント拒否。
- `muse-speech-host` テスト：`effectiveSpeechMuted === true` で TTS を呼ばず `displayed_only` を返すこと。
