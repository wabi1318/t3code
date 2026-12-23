# T3 Code sorafujitani fork 変更情報

upstream `pingdotgg/t3code` `main`（`3ab777e183`、`v0.1.17-nightly.20261214.6195` + 15 commits）ベース。

## 独自変更

### 1. サイドバーのプロジェクト別フォルダ表示のデフォルト化と並び替え

`packages/contracts/src/settings.ts`、`apps/web/src/clientPersistenceStorage.ts`、`apps/desktop/src/settings/DesktopClientSettings.ts`、`apps/web/src/components/settings/LabsSettingsPanel.tsx`、`apps/web/src/components/Sidebar.tsx`、`apps/web/src/components/sidebar/SidebarProjectFolderHeader.tsx`、`apps/web/src/components/sidebar/SidebarThreadRow.tsx`

- Web / Desktop で `boringSidebarEnabled`（Settings → Labs → Boring sidebar (group by project)）を既定で `true` にし、スレッド一覧を折りたたみ可能なネスト構造のプロジェクトディレクトリ表示にする
- 既存プロファイルは `boringSidebarConfiguredByUser` が `false` の間、`normalizePersistedClientSettings` で既定値（`true`）へ自動移行する。設定画面で明示的にオフにした場合のみフラット表示を維持する
- アーカイブしていないプロジェクトは、アクティブなスレッドが 0 件でもフォルダを残し、そこから新しいスレッドを開始できるようにする
- プロジェクトヘッダーのドラッグ＆ドロップでプロジェクト順を並び替えられる（`mod`-クリック / `Shift`-クリックで複数選択してまとめて移動、`Esc` で選択解除・ドラッグキャンセル）。並び替え実行時に **Settings → Project order** を **Manual** に切り替える

### 2. サイドバーのプロジェクトツリー操作とプロジェクト検索

`apps/web/src/lib/sidebarTree.ts`、`apps/web/src/components/Sidebar.tsx`、`apps/web/src/components/CommandPalette.tsx`、`apps/web/src/components/ui/sidebar.tsx`、`packages/shared/src/keybindings.ts`

- サイドバー内のツリー操作に Vim 風キーを追加する：`↑` / `↓`（`j` / `k`）で項目移動、`[` / `]` でプロジェクト間ジャンプ、`→` / `←`（`l` / `h`）でフォルダ・Show more の開閉および親子移動、`Enter` / `Space` でスレッドを開く・開閉
- グローバルショートカットを追加する：`mod+alt+s`（`sidebar.focus`）、`mod+shift+p`（`sidebar.searchProjects`。従来の `thread.pin` は `mod+alt+p` へ移動）、`mod+alt+arrowup` / `mod+alt+arrowdown`（前後のプロジェクト）、`mod+alt+f`（フォルダ開閉）、`mod+alt+m`（Show more / Show less 切替）
- 前後のプロジェクトへの移動は、ターミナルにフォーカスがあるときや、1 プロジェクトに絞り込んでいるときも有効にする
- プロジェクトピッカーやコマンドパレットからプロジェクトを選択すると、サイドバーをそのプロジェクトで絞り込み、先頭スレッドを自動で開く

### 3. スレッド移動・削除ショートカットと確認ダイアログ

`apps/web/src/components/Sidebar.tsx`、`apps/web/src/components/Sidebar.logic.ts`、`apps/web/src/components/chat/useThreadLifecycle.tsx`、`apps/web/src/components/ConfirmDialogHost.tsx`、`apps/web/src/confirmDialog.ts`、`packages/contracts/src/ipc.ts`

- `thread.previous` / `thread.next` に `mod+shift+arrowup` / `mod+shift+arrowdown` を追加する（`!modelPickerOpen` 時）。コンポーザーにフォーカスがある状態や非表示の `keepMounted` ポップオーバーが残っている状態でも移動でき、先頭・末尾でループする
- `mod+shift+d` / `mod+shift+backspace` で `thread.delete` を実行する（`!terminalFocus`）。右パネルからも削除でき、サイドチャットや独立ウィンドウではそのスレッドを対象にする。従来の音声入力 `composer.dictation` は `mod+alt+d` へ移動した
- サイドバーの **Settled** にあるスレッドは、各行の削除ボタンから確認のうえ削除できる（確認は設定 `confirmThreadDelete` に従う）。この操作では関連する worktree の削除を提案しない
- `ConfirmDialogOptions.initialFocus` を `destructive` バリアントでも有効にし、キーボードからのスレッド削除確認ダイアログを開いた直後に `Enter` で確定できるようにする

### 4. スレッドタイムラインビュー（Task tree / Metrics / Ctx）

`apps/web/src/components/chat/WorkTimelinePanel.tsx`、`apps/web/src/components/chat/WorkTimelinePanel.logic.ts`、`apps/web/src/rightPanelStore.ts`、`apps/web/src/closedViewStore.ts`、`apps/web/src/reopenClosedView.ts`、`scripts/scenarios/work-timeline.e2e.ts`

- 右パネルのサーフェスに **Timeline**（`work-timeline`、ランチャーショートカット `W`）を追加する。閉じたタブの再オープンにも対応する
- **Task tree** は UI の言語設定にかかわらず、最新プランと直近の作業を日本語の見出しで表示する。検索語や対象ファイルを含む作業名、親子関係、並行実行した範囲を確認できる

#### Metrics（ターンごとの実行状況とコスト）

`apps/web/src/components/chat/TimelineMetrics.tsx`、`apps/web/src/components/chat/TimelineMetrics.logic.ts`、`apps/server/src/usage/UsageService.ts`、`apps/server/src/orchestration-v2/WireProjection.ts`、`packages/shared/src/toolOutput.ts`

- 読み込み済みの全ターンと個別ターンを切り替え、モデルへのリクエスト数、ツール呼び出し数、入出力トークン数、キャッシュ利用率、経過時間の内訳を確認できる。並行したツールの実行時間は重複を除き、ツール実行時間を除いた出力トークン数／秒も表示する
- テストや lint などの検証コマンドは、同一ターン内の各コマンドの最終結果で判定する。検証の成否を判定できたターンのうち、すべての検証に成功したターンの割合を表示する。パイプなどで終了コードが隠れた場合は出力の集計行を参照する
- モデルの別名とカスタム価格を反映し、通常入力・キャッシュ読み書き・出力の基本単価から推定コストと 1 米ドルあたりのトークン数を表示する。必要な単価や入出力数が欠ける場合は合計を表示しない

#### Ctx（コンテキストの内訳）

`apps/web/src/components/chat/TimelineContext.tsx`、`apps/server/src/orchestration-v2/ThreadManagementService.ts`、`apps/server/src/orchestration-v2/Adapters/SessionContext.ts`、`packages/provider-pi/src/server/adapter.ts`

- コンテキストウィンドウの使用量に加え、指示・ツール定義・会話・ツール呼び出しと結果・要約が記録テキストに占める割合を文字数で示す。種類別の絞り込み、検索、表示中の本文のコピーに対応する
- Codex / Claude Code / Pi でセッションの記録を取得できる場合は非表示の内容や画像を除くテキストを使い、取得できない場合は T3 に保存された履歴を表示する

### 5. コンポーザー下のステータスライン

`apps/web/src/components/chat/ComposerStatusLine.tsx`、`apps/web/src/components/chat/ComposerStatusLine.logic.ts`、`apps/web/src/components/ChatView.tsx`

- Web / Desktop のコンポーザー下（`sm` 以上）に 1 行の等幅ステータスラインを表示する
- 表示項目はハーネス名・コンテキストウィンドウ使用率（`ctx <max> <pct>%` または `used`）・直近リクエストのプロンプトキャッシュヒット率（`cache hit <pct>%`）・ユーザーターン数（steering メッセージは同一 run として重複カウントしない。未読み込みの履歴がある間は `N+` と表示する）
- Codex / Claude Code は実行中に報告された使用量を反映する。Pi は最後のアシスタントメッセージで確定したトークン数も取り込む

### 6. サイドチャット既定 Full access 化とフォーカス移動

`apps/server/src/orchestration-v2/ThreadForkService.ts`、`apps/web/src/components/chat/useSideChat.ts`、`apps/mobile/src/features/threads/useStartSideChat.ts`、`apps/web/src/components/chat/SideThreadPane.tsx`、`apps/web/src/components/AppSidebarLayout.tsx`、`apps/web/src/lib/workspaceFocus.ts`

- サイドチャット作成時、親スレッドの権限モードを引き継がずサーバー側で常に `runtimeMode: "full-access"` を設定する（モデルと推論 effort は親コンポーザーの設定を引き継ぐ）。Web / Mobile 共通
- `mod+alt+arrowleft`（`chat.focusMain`）と `mod+alt+arrowright`（`chat.focusSide`）でメインチャットとサイドチャットのコンポーザーへ直接フォーカス移動できる
- サイドチャットを開いたときはツールバーではなくコンポーザーのマウントを待ってフォーカスを当てる

### 7. 右パネルの既定幅拡大・タブ切替・閉じる・フォーカス改善

`apps/web/src/hooks/usePreviewPanelInlineSize.ts`、`apps/web/src/components/RightPanelTabs.tsx`、`apps/web/src/components/ReopenClosedViewShortcut.tsx`、`apps/web/src/components/files/BrowserDocumentFrame.tsx`、`apps/web/src/browser/BrowserSurfaceSlot.tsx`、`apps/web/src/lib/workspaceFocus.ts`、`apps/web/src/keybindings.ts`

- 右パネル（インラインプレビュー）の既定幅を `540px` から `840px` に拡大する
- `rightPanelFocus` コンテキストを導入し、右パネルにフォーカスがあるときの `mod+shift+[` / `mod+shift+]`（`sideChat.previous` / `sideChat.next`）でサイドチャットだけでなく右パネルの全タブを循環切替する（フォーカス外ではスレッド切替）
- `mod+alt+t` を `rightPanel.new` の代替ショートカットとして追加し、`rightPanel.close`（`Cmd+W` 等）でアクティブタブ（複数選択時は選択タブすべて）を閉じられるようにする。Browser プレビューや HTML レンダー iframe 内からのショートカットも転送する
- タブ切替時にファイルエディタ・ファイルツリー・デバイス画面・プレビュー URL 欄・PR 詳細など各サーフェス本体（`data-panel-focus-default` / `data-file-preview-content`）へフォーカスを移す。Browser サーフェススロットはトランジション完了時にも位置を再計算する

### 8. スレッドの Pull Request をブラウザで開く機能と JIS 配列ブラケット対応

`apps/web/src/components/pullRequest/OpenThreadPullRequestDialog.tsx`、`apps/web/src/components/pullRequest/threadPullRequestPicker.logic.ts`、`apps/web/src/components/chat/ThreadDetailsPrRow.tsx`、`apps/web/src/components/ChatView.tsx`、`apps/web/src/components/CommandPalette.tsx`、`packages/shared/src/keybindingMatching.ts`

- `mod+shift+o`（`pullRequest.open`。従来の `chat.new` 副バインドを置き換え）およびコマンドパレットの **Open pull request in browser** から、スレッドに紐づく PR を外部ブラウザで開く（サイドチャット内でも動作）。複数 PR がある場合は選択ダイアログを出し、スレッド詳細の PR 行にも外部リンクボタンを追加する
- JIS 配列・日本語 IME・macOS Option レイヤーで入力される括弧文字（`{` `}` `［` `］` `｛` `｝` `「` `」` `『` `』`、`Option` 時の `“` `”` `‘` `’`）をショートカット判定時に `[` / `]` として正規化する

### 9. 既存 `keybindings.json` の置換マイグレーション対応

`apps/server/src/keybindings.ts`、`packages/contracts/src/keybindings.ts`、`packages/shared/src/keybindings.ts`、`apps/web/src/components/settings/KeybindingsSettings.logic.ts`

- `LATE_DEFAULT_KEYBINDINGS` に `replace: true` を追加し、fork で変更した既定キーバインド（`sidebar.searchProjects`、`thread.pin`、`sideChat.previous/next`、`thread.previous/next`、`composer.dictation`、`thread.delete`、`pullRequest.open`）を既存ユーザーの `keybindings.json` へ自動移行する

### 10. DeepSeek Harness・Pi・OpenCode のプロバイダー／モデルベンダーアイコン

`packages/contracts/src/server.ts`、`packages/client-runtime/src/providerBrandIcons.ts`、`packages/client-runtime/src/providerClients.ts`、`packages/provider-acp-registry/src/server/driver.ts`、`apps/web/src/components/chat/ProviderInstanceIcon.tsx`、`apps/web/src/components/chat/ModelListRow.tsx`、`apps/mobile/src/components/ProviderIcon.tsx`、`apps/mobile/src/features/threads/ThreadSettingsSheet.tsx`

- ローカル ACP レジストリのコマンド名が `dsh`（`.cmd` / `.exe` 含む）の場合に `brandIcon: "deepseek"` を付与し、Web / Mobile 共通で DeepSeek Harness 固有のブランドアイコンを表示する
- DeepSeek Harness（JSON の `[vendor, model]` 形式）および Pi / OpenCode（`vendor/model` 形式、ルーター経由含む）のモデル行は、モデル名推測を行わず明示的なベンダープレフィックスから OpenAI / Anthropic / xAI / DeepSeek のベンダーアイコンを解決する。未知ベンダーはハーネスアイコンへフォールバックする

### 11. macOS ローカルデスクトップアプリのビルド＆上書きインストール（`app-sync`）

`scripts/install-local-desktop.sh`、`package.json`、`docs/operations/00_development.md`

- `vp run app-sync` で現在のチェックアウトから macOS 用デスクトップアプリ（`arm64` / `x64`）を自動更新フィード無効でビルドし、`/Applications/T3 Code (Beta).app` を入れ替える
- 入れ替えに失敗した場合は旧アプリへロールバックする。実行中のアプリは自動再起動せず、会話データにも触れない
- ローカル署名用の証明書を設定すると、互換性のある更新ではランチャーを維持し、署名済みの更新を検証して読み込む。これにより macOS のキーチェーンへのアクセス許可を引き継げる。証明書や Electron のバージョンなどが変わると再承認が必要になる場合がある

### 12. Upstream 自動同期・コンフリクト自動解消・Fork 用 CI 調整

`.github/workflows/sync-upstream.yml`、`.github/scripts/sync-upstream.sh`、`scripts/sync-upstream.sh`、`.agents/skills/upstream-sync/SKILL.md`、`.github/workflows/ci.yml`、`.github/workflows/mobile-fingerprint-check.yml`、`pnpm-workspace.yaml`

- GitHub Actions（毎時 17 分）で `pingdotgg/t3code` の `main` を自動マージする。一時的な API 障害は最大 3 回リトライし、HTTP 409 のコンフリクト時は `upstream-sync` ラベル付きの追跡 Issue を作成・更新する
- `scripts/sync-upstream.sh` は作業中のチェックアウトを触らず専用 worktree（`.t3/upstream-sync`）で `prepare` → `verify`（`vp run check:changed upstream/main`）→ PR 経由の `publish` を実行する。macOS の launchd（毎日 17:15）から `auto` を定期実行し、コンフリクトや検証失敗を Codex CLI（既定 `gpt-6.1-sol` / `high`）で自動解消する
- `ci.yml` と `mobile-fingerprint-check.yml` は `pingdotgg/t3code` 以外のリポジトリでは Blacksmith ランナーではなく GitHub-hosted ランナー（`ubuntu-24.04` / `macos-26`）を使用する
- `pnpm-workspace.yaml` の `publicHoistPattern` に `oxfmt` / `oxlint` を追加し、新規同期 worktree でも Vite+ から確実に解決できるようにした

### 13. Pull Request の差分確認・レビュー・CI

`apps/web/src/components/GitActionsControl.tsx`、`apps/web/src/components/pullRequest/PullRequestDetailPanel.tsx`、`apps/web/src/components/pullRequest/PullRequestSummaryTab.tsx`、`apps/web/src/components/pullRequest/PullRequestTimelineTab.tsx`、`apps/web/src/components/pullRequest/PullRequestCodeTab.tsx`、`apps/web/src/components/files/PullRequestFilePanel.tsx`

- スレッドに紐づく PR の追加・削除行数をワークスペースの変更量と分けて表示する。PR 詳細のヘッダーから **Update branch** を実行できる
- **Comments** に会話をまとめ、未解決の指摘を絞り込める。レビューのスレッドへの返信、自分のコメントの削除、レビュアーごとの判定表示に対応する
- **CI** でチェック一覧を表示し、**Running** と **Failed** を単独または組み合わせて絞り込める
- **Code** では差分の **View file** からファイル全体を開ける。行にコメントを付けて **Request changes** で変更を依頼できる。**Timeline** ではコミットへのリンクをコピーできる

### 14. Sky Noir テーマ

`sky-noir.theme.json`

- 黒を基調にしたダークテーマ **Sky Noir** をインポート用のテーマファイルとして同梱する

## Upstream 追従の方針

- コンフリクト解消ルールは `.agents/skills/upstream-sync/SKILL.md` に集約する
- 両立できる fork の追加（アイコン、`app-sync`、キーバインド、パネル既定値など）は upstream の変更と併存させ、意図的に挙動を変えた箇所（サイドチャットの Full access など）は fork 側を維持し、それ以外は upstream を優先する
- ユーザー向けドキュメント（`docs/user/`）はマージ後の実挙動に合わせて更新する

## ローカライズの方針

- Web UI で追加・変更した文言は `apps/web/src/i18n/translations/` の全 11 言語（`de` / `en` / `es` / `fr` / `ja` / `ko` / `pl` / `pt-BR` / `ru` / `sv` / `zh`）すべてに同期する
