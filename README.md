# Slack 風チャットアプリ（社内専用）

顧客企業の社員だけが使う、Slack 風のチャットアプリです。
チャンネル、リアルタイムのメッセージ、スレッド返信、リアクション、メンション、未読表示、検索ができます。

管理者は、社員の招待・一時停止・削除、チャンネルからの追い出し、操作の記録（監査ログ）の確認ができます。

## ドキュメント

| 文書                                      | 内容                                                             |
| ----------------------------------------- | ---------------------------------------------------------------- |
| [要件定義書](docs/requirements.md)        | 目的、機能、作らないもの、安全・費用などの要件、法令上の前提     |
| [設計書](docs/design.md)                  | 構成図、ログインとリアルタイムの流れ、データの持ち方、API の一覧 |
| [テスト結果レポート](docs/test-report.md) | テストの方針と結果、見つけた不具合、まだしていない試験           |
| [操作マニュアル](docs/user-manual.md)     | 社員と管理者の使い方（画面写真つき）、困ったとき                 |

## 構成

公開の形は 2 つあり、どちらでも公開できます（同じ画面・同じ `ChatService` を使います）。

- **全部 AWS の形**（スタック `SlackChat`）：下の表のとおり
- **裏側を Render にした形**（スタック `SlackChatRender` ＋ `render.yaml`）：画面と Cognito は AWS、API・リアルタイム・データ（PostgreSQL）は Render。詳しくは[設計書 10 章](docs/design.md#10-裏側を-render-にした形)

| 部分         | 技術                                                |
| ------------ | --------------------------------------------------- |
| 画面         | React + TypeScript + Vite（S3 + CloudFront で配信） |
| API          | API Gateway (HTTP API) + Lambda                     |
| リアルタイム | API Gateway WebSocket API + Lambda                  |
| データ       | DynamoDB                                            |
| ログイン     | Cognito（管理者による招待制）                       |
| インフラ定義 | AWS CDK                                             |

```
packages/shared  画面と API で共有する型・入力チェック
apps/api         API の処理（ローカル開発用サーバー、Lambda 用・Render 用の入口を含む）
apps/web         画面
infra            AWS の構成（CDK）
```

## ログインの流れ

1. 管理者が「利用者の管理」で、メールアドレスと表示名を入れて社員を招待する
2. 社員に **招待コード**（`inv-` で始まる）と **仮パスワード** がメールで届く（期限 7 日）
3. 社員は、ユーザーID の欄に招待コードを入れてログインし、自分の **ユーザーID** と **パスワード** を決める
4. 次からは、ユーザーID とパスワードでログインする（メールアドレスではログインできない）

ユーザーID は英小文字で始め、英小文字・数字・「.」「_」「-」で 3〜32 文字です。ほかの人と同じ ID は使えず、あとから変えられません。

## 管理の機能

| 機能                   | できる人                                       | 内容                                                                                                                               |
| ---------------------- | ---------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------- |
| 招待・削除             | 管理者                                         | 「利用者の管理」で社員を招待する。削除するとログインできなくなり、すべてのチャンネルから外れる                                     |
| 一時停止・再開         | 管理者                                         | 停止するとすぐにログアウトされ（接続も切れる）、再開するまでログインできない。投稿と参加中のチャンネルは残る                       |
| チャンネルから外す     | チャンネルを作った人と管理者（参加している人） | チャンネル画面の「参加者 N 人」から外す。`#general` からは外せない。管理者でも、参加していない非公開チャンネルには手を出せない     |
| 操作の記録（監査ログ） | 管理者                                         | 招待・削除・停止・再開、チャンネルの作成・参加・退出・追加・外す、メッセージの削除を「誰が・いつ・何を」だけ記録する。1 年で消える |

操作の記録には、メッセージの本文と非公開チャンネルの名前を残しません（通信の秘密を守るため）。

## 開発

Node.js 22 以上が必要です。

```
npm install
npm run dev       # API と画面をまとめて起動（http://localhost:5173）
npm test          # 単体テスト
npm run typecheck # 型チェック
npm run lint      # lint
npm run test:e2e  # 画面の操作テスト（Playwright）
```

ローカルでは、初期データの利用者で試せます（ユーザーID `admin`・`tanaka`・`sato`、パスワードはいずれも `password123`）。データはメモリに置くので、止めると消えます。

保存先（DynamoDB・PostgreSQL）のテストと、Render の形の開発用サーバー：

```
docker compose up -d   # DynamoDB Local（8000 番）と PostgreSQL（55432 番）を起動
DYNAMO_ENDPOINT=http://localhost:8000 POSTGRES_URL=postgres://chat:local@localhost:55432/chat npm test
npm run dev:render     # Render の形（PostgreSQL・API は 3100 番の別サイト）で起動
```

## 裏側を Render にした形で公開する

AWS と Render に書き込む作業なので、1 つずつ確認しながら進めます。

1. **AWS 側を作る**（画面・Cognito・Render 用の IAM ユーザー）。`<名前>` は Render の Web サービスの名前（`render.yaml` の `slack-chat-api`。使われていれば Render が別の名前にするので、実際の URL に合わせる）
   ```
   cd infra
   npx cdk diff SlackChatRender -c renderApiOrigin=https://<名前>.onrender.com --profile <プロファイル>
   npx cdk deploy SlackChatRender -c renderApiOrigin=https://<名前>.onrender.com --profile <プロファイル>
   ```
2. **IAM ユーザーのアクセスキーを作る**：AWS の画面で、出力 `RenderIamUser` のユーザーにアクセスキーを作る。キーはチャットやファイルに貼らず、次の手順で Render の画面に直接入れる
3. **Render 側を作る**：Render の画面で「New → Blueprint」からこのリポジトリを選ぶ。聞かれた値を入れる
   - `WEB_ORIGIN`：出力 `SiteUrl`
   - `USER_POOL_ID`・`USER_POOL_CLIENT_ID`：出力の同じ名前の値
   - `AWS_ACCESS_KEY_ID`・`AWS_SECRET_ACCESS_KEY`：手順 2 のキー
   - `BOOTSTRAP_ADMIN_EMAIL`：最初の管理者のメールアドレス（利用者が 1 人もいないときだけ招待する。招待が届いたら消してよい）
4. **画面を上げる**（最後に公開後の確認も流れる）
   ```
   node infra/deploy-web.mjs --stack SlackChatRender --profile <プロファイル>
   ```

無料プランの注意：Web サービスは 15 分使われないと止まり、次に開くと起きるまで 1 分ほどかかります。**無料の PostgreSQL は作ってから 30 日で使えなくなり、さらに 14 日で中身ごと消えます**（バックアップなし）。試用だけに使い、本番で使うなら有料プランにしてください。

## CI と検証環境への自動デプロイ

GitHub Actions（`.github/workflows/ci.yml`）で、次のことを自動で行います。

| いつ                      | 何をするか                                                                                                                                     |
| ------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| PR を出した・更新したとき | 書き方（Prettier・ESLint）、型、ビルド、依存部品の脆弱性、自動テスト（メモリ・DynamoDB・PostgreSQL の 3 つの保存先）、画面のテスト（ブラウザ） |
| main に入ったとき         | 同じ確かめに合格したら、**検証環境**（裏側を Render にした形）へ自動で出す                                                                     |

- **検証環境** = 裏側を Render にした形（`SlackChatRender` ＋ `render.yaml`）。順番は「Render にこのコミットの版を出すよう頼む → 入れ替わるのを待つ → 画面を S3 に上げる → 公開後の確認」。
- **本番** = 全部 AWS の形（`SlackChat`）。自動では出さず、今までどおり確認を取ってから手で出す。
- AWS には鍵を置かずに入る（GitHub が発行する一時的な身分証＝OIDC。このリポジトリの `staging` 環境の実行だけを受け付け、できるのは画面のファイルの置き換えと CloudFront の控えの削除だけ）。

### 最初に 1 回だけする準備

下の準備が済むまでは、自動デプロイは飛ばされます（CI の確かめは準備なしで動きます）。

1. **AWS 側に役割を作る**：上の「裏側を Render にした形で公開する」の手順 1 の `cdk deploy` で一緒に作られる（`infra/cdk.json` の `githubRepo`）。出力 `GitHubDeployRoleArn` を控える。
   - このアカウントに GitHub の OIDC プロバイダーがもうあれば、`-c githubOidcProviderArn=<ARN>` を付ける（ほかのアプリと共有し、作り直さない）。
2. **Render の Deploy Hook を控える**：Render の画面で `slack-chat-api` → Settings → Deploy Hook の URL をコピーする。この URL は合言葉なので、チャットやファイルに貼らない。
3. **GitHub に staging 環境を作る**：リポジトリの Settings → Environments → New environment で `staging` を作る。
   - Deployment branches を「Selected branches」にして `main` だけにする。
   - Environment secrets に `RENDER_DEPLOY_HOOK_URL`（手順 2 の URL を直接貼る）。
   - Environment variables に `AWS_STAGING_ROLE_ARN`（手順 1 の出力）。
4. （おすすめ）**合格しないとマージできないようにする**：Settings → Branches（または Rules）で `main` に「Require status checks to pass」を付け、`書き方・型・ビルド`・`自動テスト`・`画面のテスト（ブラウザ）` を選ぶ。

## 法令上の前提（重要）

このアプリは **顧客企業が自社の社員だけで使う社内ツール** として作っています。

- **電気通信事業法**：社内専用（自己の需要のための利用）なので、原則として電気通信事業の届出の対象外と考えています。この前提を守るため、利用者が自分で登録する機能はなく、管理者が招待した人だけが使えます。
  **社外の会社や一般の人にも提供する場合は、届出が必要になる可能性があります。** その場合は、提供を始める前に総務省の「電気通信事業参入マニュアル」や窓口で要否を確認してください。
- **通信の秘密**：管理者でも、自分が参加していない非公開チャンネルの内容は読めません。メッセージ本文はサーバーのログに出しません。
- **個人情報**：保存する個人情報はメールアドレスと表示名だけです。

上記は開発時の整理であり、法的な助言ではありません。運用を始める前に、顧客の法務担当にご確認ください。
