# AIRI + Irodori ローカル試用環境

作成日：2026-10-05（日本時間）。状態：インストール・デスクトップ起動・ローカル音声生成を確認済み。

## 配置と版

| 項目 | 内容 |
| --- | --- |
| AIRI | `C:\Users\danie\AI\airi` |
| 公式リポジトリ | <https://github.com/moeru-ai/airi> |
| 取得したコミット | `7187df8caf9dfc8b6c6d5473bf1f4c446e2a8c86` |
| パッケージの版 | `0.12.0-beta.5` |
| デスクトップ | `@proj-airi/stage-tamagotchi`（Electron） |
| Node.js | `26.7.0`。`.local-tools` 内へ配置。公式SHA256と照合済み |
| pnpm | `11.24.0`。Corepackの保存先も `.local-tools` 内 |
| Irodoriサーバー | `C:\Users\danie\AI\Irodori-TTS-Server` の既存 `.venv` |
| Irodoriモデル | `Aratako/Irodori-TTS-v5-Small` |
| AIRI設定の保存先 | `.local-runtime/profile` |

検討用MDは [ai-companion-brainstorm.md](./ai-companion-brainstorm.md) へ移動した。
Epicurus2側の元ファイルは移動済み。関連資料へのリンクは修正した。

## 起動

PowerShellで次のコマンドを実行する。

```powershell
cd C:\Users\danie\AI\airi
.\scripts\start-local-airi.ps1
```

スクリプトはプロジェクト内のNode.jsを使用する。システムのNode.jsは変更しない。
Irodoriが起動していなければ、既存のPython環境でバックグラウンド起動する。
モデルの読み込み完了後、AIRIの公式 `start` コマンドを実行する。
このコマンドは起動時にデスクトップをビルドする。

Irodoriだけを起動する場合は、次のコマンドを実行する。

```powershell
.\scripts\start-local-irodori.ps1
```

サーバーは `127.0.0.1:8088` で待ち受ける。起動時のモデル読み込みは今回約97秒だった。
起動スクリプトは既に動いているIrodoriを再利用する。
AIRIを完全終了すると、起動スクリプトが保存済みPIDとコマンドを確認し、8088番のIrodoriとその子プロセスも停止する。
既に起動していたIrodoriを再利用した場合も停止対象になる。
終了は通知領域のAIRIアイコンから［終了］を選ぶ。ウィンドウの×は非表示にするだけ。
PowerShellウィンドウを強制的に閉じた場合は、Irodoriの停止を保証しない。
この連動終了は2026-10-24に追加した。Irodoriだけを起動した場合は自動停止しない。

## 初回試用時に保存した音声設定

AIRIの「設定 → プロバイダー → 音声 → OpenAI互換」で、次の値を設定した。

| 設定 | 値 |
| --- | --- |
| APIキー | `local-irodori`（AIRIの入力要件を満たすダミー値） |
| Base URL（詳細） | `http://127.0.0.1:8088/v1/` |
| Model | `irodori-tts` |
| Voice | `none` |
| 速度 | `1` |
| SSML | 無効 |

「設定 → モジュール → 音声」でも、OpenAI互換を選択した。
モデル `irodori-tts` とVoice Name `none` を確認した。画面を再読み込みしても設定は保持された。

`none` は参照音声を使わないテスト設定。
現在のIrodoriの `voices` フォルダーに登録音声はない。
画面の「利用可能な音声がありません」は、一覧取得に対応しないプロバイダーでも表示される。
カスタム音声名 `none` での生成は成功した。
キャラクターの声を固定するには、Irodori側で参照音声を登録する必要がある。

## 接続試験の結果

テスト文：`こんにちは。音声の接続を確認しています。`

| 試験 | 結果 |
| --- | --- |
| `/health` と `/v1/models` | HTTP 200。モデル読み込み完了 |
| APIへの直接POST | WAV 487,724 bytes、5.08秒。生成約25.54秒、通信込み約25.57秒 |
| AIRIのプロバイダー画面 | HTTP 200。生成3.03秒。再生バーが5.08秒まで進んだ |
| AIRIの通常音声モジュール | HTTP 200。生成3.07秒。再生バーが5.08秒まで進んだ |

後の2回は同じモデルが読み込み済みの状態。数値は短文1件の生成時間で、会話全体の遅延ではない。
音声の取得・デコード・再生進行を確認した。声質の好みや会話の自然さは未評価。
AIRI本体のソース改修や、変換用サーバーの新規開発は不要だった。
今回のElectron版では、IrodoriのCORS設定を変更せずに接続できた。
Web版の接続は未確認。

直接試験の音声は `.local-runtime/irodori-connection-test.wav` に保存した。
サーバーログは `.local-runtime/irodori.stdout.log` と `.local-runtime/irodori.stderr.log` に保存した。

## インストールと検査

| コマンド・操作 | 結果 |
| --- | --- |
| `git clone https://github.com/moeru-ai/airi.git C:\Users\danie\AI\airi` | 成功 |
| `pnpm install --frozen-lockfile` | 成功。workspace依存関係とElectronをインストール |
| `pnpm -F @proj-airi/stage-tamagotchi build` | 成功 |
| `pnpm -F @proj-airi/stage-tamagotchi start` | 成功。Live2Dキャラクターと設定画面を表示 |
| `scripts/start-local-irodori.ps1` | 起動済みサーバーの認識と読み込み状態の確認に成功 |

最初は `pnpm dev:tamagotchi` を試した。
音声認識モデルの大きなダウンロードが起動を待たせたため、通常ビルドとプレビュー起動へ切り替えた。
音声認識はまだ設定していない。

`pnpm lint` は、`.local-tools` 内のダウンロード済みpnpmまで検査し、失敗した。
ソース検査では `.local-tools` と `.local-runtime` を明示的に除外する。
除外指定はコマンドに渡す。上流のESLint設定は変更しない。再検査はエラー0件・既存警告683件を出力したが、終了時にプロセスが異常終了した（終了コード `-1073741819`）。全体lintの正常終了は未確認。

```powershell
$env:PATH = "$PWD\.local-tools\node-v26.7.0-win-x64;$env:PATH"
$env:COREPACK_HOME = "$PWD\.local-tools\corepack"
pnpm exec eslint . --ignore-pattern '.local-tools/**' --ignore-pattern '.local-runtime/**'
```

追加・移動した文書の検査は、次のコマンドで正常終了した（終了コード0）。

```powershell
pnpm exec moeru-lint docs/ai/adr/ai-companion-brainstorm.md docs/ai/adr/local-airi-irodori-setup.md
```

2つの起動スクリプトはPowerShellの構文解析に成功した。
アプリのソースを変更していないため、追加の単体テストとtypecheckは実行していない。

## 2026-10-05追記：カスタム音声が戻る・チャットで音声を生成しない

原因は2つあった。

- 「モジュール → 音声」の音声名だけを変更していた。画面を開き直すと、プロバイダーに保存した `none` が会話用の選択を上書きした。
- AIRIの読み上げがミュートだった。ミュートは再生だけでなく、次の応答の音声生成も停止する。

この版の `packages/stage-pages/src/pages/settings/modules/speech.vue` にある `syncOpenAICompatibleSettings()` は、画面を開くとプロバイダーのModelとVoiceを会話用設定へ適用する。
今回、AIRI本体のソースは変更せず、次の設定で解消した。

1. 「設定 → プロバイダー → 音声 → OpenAI互換」のVoiceを `KonomiKohara` に変更する。
2. 「設定 → モジュール → 音声」のVoice Nameも `KonomiKohara` にそろえる。
3. 音声名の入力後、Tabキーで入力欄から移動して編集を確定する。
4. キャラクター横、またはチャット上部のスピーカーボタンでミュートを解除する。

ボタンが「ミュートを解除 / Unmute」の場合、読み上げは無効。
ボタンが「音声をミュート / Mute」の場合、読み上げは有効。
マイクのミュートと、読み上げのミュートは別の設定。

Irodori側の `voices/voices.json` は、利用者が登録した3件の参照音声を使用する。
登録IDは `KonomiKohara`。Voiceの指定は大文字・小文字も合わせる。

確認結果：

- 音声設定画面を戻って開き直しても `KonomiKohara` を保持した。
- 設定画面を再読み込みしても `KonomiKohara` を保持した。
- 設定済みLLMとのチャットで「こんにちは」の応答を確認した。
- その応答に対し、Irodoriが `voice=KonomiKohara` で3件の参照音声を読み込んだ。
- `/v1/audio/speech` はHTTP 200。生成6.63秒、音声1.40秒、WAV 134,444 bytes。

初回試用時の `none` とLLM未設定の記録は、この追記より前の状態を示す。追記後の文書lintは成功した。`pnpm lint` は87エラー・683警告で終了した。エラーはすべて `.local-tools` のpnpm本体、または `.local-runtime/profile` の生成済み設定ファイルにあった。今回、アプリのソースは変更していない。

## 次に試すこと

1. LLMを「プロバイダー」と「モジュール → 意識」で設定する。
2. 文字会話とIrodoriの読み上げを組み合わせる。
3. キャラクター用の参照音声をIrodoriへ登録する。
4. 音声認識を設定し、雑談中の応答速度と割り込みを試す。
5. 実際の作業中に常駐させ、集中中の声かけを評価する。

LLMのAPIキーやアカウントは未設定。既存アプリの秘密情報は転用していない。
完全な音声会話、iPhone連携、記憶共有、予定・通知は今回の試験に含まない。

## 上流更新への備え

Gitの `origin` は公式AIRIのまま。本体コードと依存関係の固定ファイルは変更していない。
追加したファイルは検討MD、試用記録、ローカル起動スクリプト。
`.local-tools` と `.local-runtime` は `.git/info/exclude` でGitの管理対象から除外した。

更新前に、追加ファイルと `.local-runtime/profile` を保存する。
本体改造を始める段階でフォークと作業ブランチを作成する。
上流更新後は、ビルド・キャラクター表示・Irodori接続を再確認する。


## 全文合成の試用と時間の計測（2026-10-05）

返答の長さを変えず、Irodori接続の自動読み上げを全文合成に変更した。
対象はOpenAI互換の音声プロバイダーで、プロバイダー設定のモデルが `irodori-tts` の場合。

- AIRIは回答の入力終了まで文章をため、1回の音声生成に渡す。
- Irodoriへ `irodori.chunking_enabled: false` をAPI本文で送る。
- 文字のストリーミング表示は維持する。
- 感情などの特殊マーカーは音声チャンクの後で処理する。文章中の位置とは同期しない。
- LLMのプロンプト、返答の長さ、参照音声ファイルは変更していない。

### 実測

テスト返答：`こんにちは、今日はいい天気ですね。ゆっくりお話ししましょう。`
30文字・2文の全体が1回の生成になった。
109文字の追加テストでも、Irodori内部の分割なしで1回の生成になった。
追加テストはLLM 2.76秒、TTS 17.98秒、生成音声17.28秒だった。
この回は参照音声の準備4.29秒、モデル生成7.35秒、音声デコード1.69秒、電子透かし処理4.32秒だった。

| 計測対象 | 時間 | 範囲 |
| --- | ---: | --- |
| LLM inference | 7.31秒 | LLMリクエスト開始から応答ストリーム終了まで |
| TTS synthesis | 8.76秒 | 音声パイプラインの生成要求から音声データのデコード完了まで |
| Irodoriサーバー処理 | 8.72秒 | 参照音声の準備と音声生成を含むサーバー処理 |
| Audio playback | 5.48秒 | 生成された音声の再生時間 |

TTSの時間には待ち行列、参照音声の処理、転送、クライアントのデコードも含む。
再生時間は合成時間とは別。
このテストでは参照音声の準備に約4.07秒、モデルの音声生成に約3.72秒かかった。
参照音声は54ファイルの設定だった。サーバーは120秒の上限に達し、30ファイル分を取り込んだところで切り詰めた。
この参照設定は変更していない。

### 今後の確認方法

設定 → システム → 開発者 → IO Tracerを開く。
計測画面で録画を開始してからチャットを送る。
`LLM` は文章生成、`TTS` は音声合成、`Playback` は再生の時間。
上部の値は複数回の平均。各バーを選ぶと、その処理の時間を確認できる。

「IOトレースを自動記録」も有効にした。
保存先は `.local-runtime/profile/io-traces/*.jsonl`。
画面での録画とファイルへの自動記録は別の機能。
ファイル記録にはタイミングと件数が保存され、プロンプトや返答本文は保存されない。

### 変更箇所と戻し方

`packages/pipelines-audio/src/processors/tts-chunker.ts` に `wholeResponse` オプションを追加した。
通常の文章分割は既定のまま。
`packages/stage-ui/src/components/scenes/Stage.vue` でIrodori接続だけに適用した。
元の方式に戻す場合は、Stageの `wholeResponse` をfalseにし、Irodoriの `chunking_enabled: false` を外して再ビルドする。

### 検証

- `pnpm -F @proj-airi/pipelines-audio exec vitest run`: 7ファイル・57テスト成功。
- `pnpm -F @proj-airi/pipelines-audio build`: 成功。
- `pnpm typecheck`: 55パッケージ成功。
- `pnpm -F @proj-airi/stage-ui typecheck`: 最終のAPIオプション送信変更後も成功。
- `pnpm -F @proj-airi/stage-tamagotchi build`: 成功。
- `pnpm lint`: 90エラー・683警告で失敗。全エラーは `.local-tools` と `.local-runtime` 内。変更したソースにlintエラーはない。
- `pnpm exec eslint packages/pipelines-audio/src/processors/tts-chunker.ts packages/pipelines-audio/src/processors/tts-chunker.test.ts packages/stage-ui/src/components/scenes/Stage.vue docs/ai/adr/local-airi-irodori-setup.md`: 0エラー・既存8警告。
- `git diff --check`: 成功。


## 文単位の先行生成へ調整（2026-10-05）

全文合成を試したあと、長い返答の開始待ち時間を減らすため、Irodori接続を文単位の生成へ調整した。
現在はこの節の方式を使う。上の全文合成の節は試用時の記録。

- 2文以上、かつ30文字以上になった文末で区切る。
- 1文でも50文字以上なら、その文末で区切る。
- 読点では区切らない。長い1文は50文字を超える場合がある。
- 短い返答はまとめる。最後の短い残りも読み上げる。
- 文字数は空白を除いた書記素の数。日本語の通常の文字では、ほぼ見た目の文字数に一致する。
- LLMの回答の長さと参照音声は変えない。
- Irodori内部の自動分割は無効のまま。分割はAIRI側で管理する。

設定値はStage.vueの `sentenceChunking: { minChars: 30, maxChars: 50, sentences: 2 }`。
全文合成に戻す場合は、同じ場所を `wholeResponse: usesIrodori()` に戻して再ビルドする。

AIRIは音声生成と再生を別々に進める。
前の音声を再生している間にも、次の音声生成を進められる。
IrodoriのGPU処理は既存の設定どおり1件ずつ実行する。
次の音声生成が前の再生時間より長い場合は、再生の間に待ち時間が残る。
IO TracerのTTS時間には、サーバーでの順番待ちも含まれる。

### 検証

- `pnpm -F @proj-airi/pipelines-audio exec vitest run`: 7ファイル・63テスト成功。
- 短い2文、読点を含む複数文、長い1文、短文の連続、応答終了前の生成開始をテストした。
- 音声再生の終了前に次の生成を進め、再生順を維持するテストも成功した。

- `pnpm -F @proj-airi/pipelines-audio build`: 成功。
- `pnpm typecheck`: 55パッケージ成功。
- `pnpm -F @proj-airi/stage-tamagotchi build`: 成功。
- `pnpm lint`: 90エラー・683警告で失敗。全エラーは `.local-tools` と `.local-runtime` 内。
- 変更した4ソースファイルと設定メモへの個別ESLint: 0エラー・既存8警告。
- `git diff --check`: 成功。

### アプリでの実測

前回の109文字・4文のテスト返答は、52文字・2文と57文字・2文に分かれた。
文を途中で切らないため、目安の50文字を少し超えた。
LLMは2.53秒、前半のTTSは11.63秒だった。
LLMの完了前に前半のTTS要求を開始していた。
前半音声8.52秒の再生中に後半の生成が進んだ。
後半のTTS計測は順番待ち込み23.28秒。実際の生成処理は約11.92秒だった。
前半の再生終了から後半の開始まで約3.40秒の間が残った。
このGPU環境では、分割だけで間を完全になくせるとは限らない。

録画ファイル: `.local-runtime/profile/io-traces/2026-10-05T11-28-51-610Z.jsonl`。

## Irodori v5 対応（2026-12-14）

ローカルのIrodoriサーバーのモデルを `Aratako/Irodori-TTS-v4-Small` から `Aratako/Irodori-TTS-v5-Small` に更新した。
v5は演技を、Style captionとタグの2つで指示する。
AIRIは、この2つをIrodoriを使うときだけ扱う。
「Irodoriを使う」とは、有効な音声プロバイダーが `openai-compatible-audio-speech` で、そのModelが `irodori-tts` であること。
他の音声プロバイダーの音声リクエスト・プロンプト・表示・分割は変えていない。

### カードの話し方の指示（Style caption）

キャラクターカードに、話し方の指示を保存できる。
カード編集画面の音声設定の近くにある複数行の欄に、1〜2文で書く。
値はカードの `modules.speech.style_caption` に入る。
空にして保存すると、値は消える。
カードの保存・読み込み・JSONの書き出しと取り込みで、値は保たれる。

音声リクエストでは、前後の空白を除いて空でないときだけ `irodori.style_caption` に入れる。
空なら、この項目ごと送らない。
v4の `caption` は送らない。
`irodori.chunking_enabled: false` は今までどおり送る。
Style captionは256トークンを超えるとサーバーがエラーを返す。短く書く。

### LLMのタグ

Irodoriを使うときだけ、LLMにタグの書き方を指示する。
指示は、既存のランタイムプロンプトの末尾に節として加える。
Irodoriを使わないときのプロンプトは変わらない。

- 各文の先頭に、英語小文字の演技タグを置く。例：`[cheerful, animated]`
- 息・笑い・間などの音は、その位置に自由記述タグで書く。例：`[soft breathy giggle]`、`[pause]`
- 範囲タグは `soft`、`whisper`、`slow`、`fast`、`forceful`、`emphasis`、`stress` の7種類だけを使う。必ず閉じる。
- ACTの `<|...|>` 制御トークンとは別物。両方を使う。

応答の分類では、7種類の範囲タグを発話として扱う。
大文字小文字は区別しない。
中身は読み上げとチャットの両方に残る。
`<think>` などの他のタグは、今までどおり思考として扱う。
`<whisper >` のように名前の後ろに空白があるタグも、範囲タグとして扱う。

合成前の分割では、タグを文字数に数えない。
自由記述タグの途中では分割しない。
開いたままの範囲タグは、まとまりの末尾で閉じ、次のまとまりの先頭で開き直す。
タグだけのまとまりは、前のまとまりに付ける。
閉じたまとまりは、最大250ミリ秒だけ次の発話を待つ。待ちは閉じた時点から数え、後から届く空白やタグでは延びない。

### 表示ではタグを除く

タグは声のための指示であり、人が読む文字ではない。
Irodoriを使うときは、次の表示からタグを除く。

- チャットの吹き出し
- コピーする文字列
- 返信の引用プレビュー
- 字幕とpresentチャネルへ送る文字列

範囲タグは、タグだけを除いて中身を残す。
自由記述タグは、英字で始まり、英字・空白・カンマ・ハイフン・アポストロフィだけからなる `[...]` に限って除く。
Markdownのリンク、チェックボックス、日本語の角かっこ、コードは除かない。
定義のある参照リンク `[text][ref]` と、定義の行 `[ref]: https://...` も除かない。
タグを除いた跡に、二重の空白や、句読点の前の空白を残さない。

保存するメッセージ本文と、LLMに返す会話履歴には、タグを残す。
