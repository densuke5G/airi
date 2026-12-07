# Phase 3 実装指示書：アプリウィンドウ単位のオンデマンド画面共有

対象リポジトリ：`C:\Users\danie\AI\airi`（および契約確認のみ `C:\Users\danie\AI\metrodoros`）
全体計画：[README.md](./README.md)
前提：[Phase 1](./phase-1-metrodoros-mcp-bridge.md) および [Phase 2](./phase-2-airi-speech-mute-sync.md) が完了していること。

---

## 1. このフェーズのゴール

ユーザーが AIRI 上で自分の責任で選んだ **特定のアプリウィンドウ（1つ）** だけを「Muse に共有 ON」にできるようにし、Muse が自律チェックで `shared_window_capture` MCP ツールを呼んだ瞬間だけ、そのウィンドウの最新1枚を軽量 WebP でオンデマンド返却する仕組みを実装する。

1. 共有状態と対象ウィンドウの選択は **ローカルユーザー操作のみで変更可能** とし、クラウド側からは絶対にON/変更できないようにする。
2. デスクトップ全体（`screen:` ソース）は除外し、単一アプリウィンドウ（`window:` ソース）のみ選択対象とする。
3. 共有 ON 中はステージ上に視認性の高い **「Muse共有中: <アプリ名> [停止]」常時バッジ** を表示し、共有の切り忘れを防ぐ。

---

## 2. 事前確認ファイル

- [packages/electron-screen-capture/src/main/index.ts](../../../packages/electron-screen-capture/src/main/index.ts)
- [packages/electron-screen-capture/src/vue/use-electron-screen-capture.ts](../../../packages/electron-screen-capture/src/vue/use-electron-screen-capture.ts)
- [apps/stage-tamagotchi/src/shared/eventa/muse-bridge.ts](../../../apps/stage-tamagotchi/src/shared/eventa/muse-bridge.ts)（Phase 2 で作成）
- [apps/stage-tamagotchi/src/main/services/airi/muse-bridge/index.ts](../../../apps/stage-tamagotchi/src/main/services/airi/muse-bridge/index.ts)（Phase 2 で作成）
- [packages/stage-ui/src/components/scenes/Stage.vue](../../../packages/stage-ui/src/components/scenes/Stage.vue)
- [apps/stage-tamagotchi/src/renderer/components/stage-islands/controls-island/index.vue](../../../apps/stage-tamagotchi/src/renderer/components/stage-islands/controls-island/index.vue)

---

## 3. 変更・新規作成ファイル一覧と実装仕様

### 3.1 Eventa 契約と Main プロセス側オンデマンド取得

- **`[MODIFY] apps/stage-tamagotchi/src/shared/eventa/muse-bridge.ts`**
  - 以下の型・Eventa チャネルを追加する：
    - `MuseWindowSourceSummary`（`sourceId: string`, `name: string`）
    - `MuseWindowShareState`（`enabled: boolean`, `sourceId: string | null`, `windowTitle: string | null`）
    - `museBridgeListWindows`（Main から `types: ['window']` の候補一覧を返す。`screen:` は含めない）
    - `museBridgeSetWindowShare`（Renderer からの選択・ON/OFF 指定）
- **`[MODIFY] apps/stage-tamagotchi/src/main/services/airi/muse-bridge/index.ts`** ＆ **`[MODIFY] .../*.test.ts`**
  - Main プロセス内で共有状態 `{ enabled: boolean, sourceId: string | null, windowTitle: string | null }` を唯一の正本として管理する（初期値は必ず `enabled: false, sourceId: null, windowTitle: null`）。
  - `museBridgeSetWindowShare` 受信時は Valibot で `sourceId` が `window:` プレフィックスであることを検証し、`screen:` 等を拒否する。
  - 共有状態が変わるたびに `POST /v1/bridge/host-state` で `shared_window_title`（OFF 時は `null`）を Metrodoros へ通知する。
  - SSE で `capture_window_request`（`request_id`）を受信した際の処理：
    1. `enabled === false` または `sourceId === null` の場合、**Electron のキャプチャ API を一切呼ばず** 即座に `POST /v1/bridge/window-frame` へ `{ request_id, shared: false }` を送信する。
    2. `enabled === true` の場合、Main プロセスから `desktopCapturer.getSources({ types: ['window'], thumbnailSize: { width: 1280, height: 1280 }, fetchWindowIcons: false })` で対象 `sourceId` のみを探す。
    3. 対象ウィンドウが閉じられていて見つからない場合は、自動的に共有状態を `enabled: false` に戻して `host-state` を更新した上で `{ request_id, shared: false }` を返す。
    4. 見つかった場合は `NativeImage` を WebP（または PNG/JPEG フォールバック後、サイズ上限 `250KB` 以内に収まるようリサイズ・品質調整）へエンコードし、Base64 で `POST /v1/bridge/window-frame` へ送信する。ローカルディスクには一時ファイルを含め一切保存しない。

### 3.2 ウィンドウ選択 UI と共有中常時バッジ

- **`[NEW] packages/stage-ui/src/components/scenarios/muse-window-share.vue`**
  - 起動中のアプリウィンドウ一覧を取得・更新して1つを選択し、共有を ON/OFF できるピッカーパネル（またはモーダル/ポップオーバー）を作成する。
  - 共有 ON 中にステージ上に重なり表示する **「Muse共有中: <アプリ名> [停止]」常時バッジ** コンポーネント（または同コンポーネント内のバッジモード）を用意し、ワンクリックで即座に共有を停止できるようにする。
  - スタイリングは `enforce-rules-for-unocss` と `DESIGN.md` に準拠する。
- **`[MODIFY] apps/stage-tamagotchi/src/renderer/components/stage-islands/controls-island/index.vue`** ＆ **`[MODIFY] packages/stage-ui/src/components/scenes/Stage.vue`**
  - コントロールアイランドに「画面をMuseと共有」ボタンを追加し、共有中バッジを Stage 上（既存の `ZenoNotice` 等と干渉しない位置）へ配置する。
- **`[MODIFY] packages/i18n/src/locales/{en,ja}/stage.yaml`**
  - ウィンドウピッカー・共有中バッジ・停止ボタンの文言を追加する（`en` と `ja` のみ）。

---

## 4. 受入条件とセキュリティ検証観点

1. **OFF 時の完全非撮影**：共有が OFF の状態で SSE `capture_window_request` が届いても、`desktopCapturer.getSources` が一度も呼ばれず `{ shared: false }` が返ること。
2. **`screen:` 拒否**：Renderer や外部入力から `screen:0:0` のようなデスクトップ全体ソースが渡された場合でも拒否されること。
3. **ウィンドウ消失時の安全リセット**：共有中に対象アプリが閉じられた場合、クラッシュせず共有状態が自動で `enabled: false` に戻りバッジが消えること。
4. **サイズ・非永続化**：送信されるフレームが上限（300KB 未満、目標 250KB 以下）に収まり、ローカルにも一時ファイルを作成しないこと。

---

## 5. 検証コマンド

```powershell
pnpm --dir C:\Users\danie\AI\airi -F @proj-airi/stage-ui typecheck
pnpm --dir C:\Users\danie\AI\airi -F @proj-airi/stage-tamagotchi typecheck
pnpm --dir C:\Users\danie\AI\airi -F @proj-airi/stage-ui exec vitest run
pnpm --dir C:\Users\danie\AI\airi -F @proj-airi/stage-tamagotchi exec vitest run
pnpm --dir C:\Users\danie\AI\airi lint
```
