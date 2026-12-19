# 設計書：社内チャット（Slack 風チャットアプリ）

| 項目   | 内容                                                                |
| ------ | ------------------------------------------------------------------- |
| 版     | 1.0                                                                 |
| 作成日 | 2026 年 12 月 19 日                                                 |
| 対象   | 講師、開発・保守の担当者                                            |
| 関連   | [要件定義書](requirements.md)、[テスト結果レポート](test-report.md) |

## 1. 全体の構成

AWS のサーバーレスの部品で組み立てる。サーバーを常に動かしておく必要がなく、使っていない間はほとんど費用がかからない。

```mermaid
flowchart LR
  user["社員のブラウザ"]
  subgraph AWS["AWS 東京リージョン"]
    cf["CloudFront<br/>画面の配信"]
    s3["S3<br/>画面のファイル（非公開）"]
    http["API Gateway<br/>HTTP API"]
    ws["API Gateway<br/>WebSocket API"]
    apiFn["Lambda<br/>API の処理"]
    wsFn["Lambda<br/>接続の受付"]
    main[("DynamoDB<br/>Main テーブル")]
    conn[("DynamoDB<br/>Connections テーブル")]
    cognito["Cognito<br/>ログイン"]
  end
  user -->|画面を開く| cf --> s3
  user -->|ログイン| cognito
  user -->|"読み書き（トークン付き）"| http --> apiFn
  user <-->|リアルタイム| ws --> wsFn
  apiFn --> main
  apiFn --> conn
  apiFn -->|知らせを送る| ws
  apiFn -->|招待・停止・削除| cognito
  wsFn --> conn
  wsFn --> main
  http -.->|トークンの確認| cognito
```

| 部分         | 使うもの                                           | 役目                                                                                                |
| ------------ | -------------------------------------------------- | --------------------------------------------------------------------------------------------------- |
| 画面         | React + TypeScript + Vite、S3 + CloudFront         | 3 列の画面（サイドバー・メッセージ・スレッド）。S3 は直接公開せず、CloudFront 経由（OAC）でだけ読む |
| API          | API Gateway（HTTP API）+ Lambda（Node.js 24、ARM） | 読み書きのすべて。Cognito のトークンを API Gateway が確かめる                                       |
| リアルタイム | API Gateway（WebSocket API）+ Lambda               | 投稿などの知らせを、参加者の画面へすぐ届ける                                                        |
| データ       | DynamoDB（使った分だけ払う設定）                   | Main：利用者・チャンネル・メッセージ・操作の記録。Connections：接続と入場券                         |
| ログイン     | Cognito ユーザープール                             | 招待制。自分で登録する入口はない                                                                    |
| 構成の定義   | AWS CDK（TypeScript）                              | 上の部品すべてを、コードで作る・変える                                                              |

## 2. プログラムの分け方

```
packages/shared  画面と API で共有する型・入力チェック（zod）・絵文字・メンションの書き方
apps/api         API の処理
  service.ts       ChatService：権限の確認と、すべての操作の中身
  router.ts        URL と ChatService の対応
  ports.ts         データの保存先・ログイン・配信の「差し込み口」（インターフェース）
  memory-*.ts      保存先のメモリ版（テストとローカル開発用）
  aws/             保存先の DynamoDB 版、Cognito、配信、Lambda の入口
  local/           ローカル開発用のサーバー（Cognito の代わりも含む）
apps/web         画面
infra            AWS の構成（CDK）、公開の手順、公開後の確認（smoke）
e2e              ブラウザのテスト（Playwright）
```

設計の要点：

- **権限の確認は `ChatService` の 1 か所に集める**。画面や URL の側では判断しない。そのため、どの入口から呼ばれても同じ決まりが守られる。
- **保存先は差し替えられる**。`Repository` というインターフェースを通して読み書きし、本番は DynamoDB 版、テストとローカル開発はメモリ版を使う。同じテストを両方に流して、動きが同じことを確かめる。
- ログインと配信も同じく差し替えられる（本番：Cognito と API Gateway、ローカル：開発用の代わり）。AWS がなくても、パソコンだけで開発とテストができる。

## 3. ログインの流れ

Cognito の「ユーザー名」には招待コードを使う。「ユーザーID」は Cognito の `preferred_username`（あとから設定できる別名）として持つ。ログインは、ユーザー名（招待コード）か別名（ユーザーID）でできるが、メールアドレスではできない設定にしている。

```mermaid
sequenceDiagram
  actor A as 管理者
  actor U as 社員
  participant W as 画面
  participant API as API（Lambda）
  participant C as Cognito
  A->>API: 招待（メールアドレス・表示名）
  API->>C: 利用者を作る（ユーザー名＝招待コード inv-xxxxxxxx）
  C-->>U: 招待メール（招待コード・仮パスワード、期限 7 日）
  U->>W: 招待コードと仮パスワードを入れる
  W->>C: ログイン
  C-->>W: 新しいパスワードが必要
  U->>W: ユーザーID と新しいパスワードを決める
  W->>C: 新しいパスワードと preferred_username を送る
  C-->>W: トークン（1 時間。更新用は 30 日）
  W->>API: トークン付きで呼ぶ
  API->>API: トークンの preferred_username を利用者の記録に写す
```

- ユーザーID の決まり：英小文字で始め、英小文字・数字・「.」「_」「-」で 3〜32 文字。`inv-` で始まるものは使えない。ほかの人と同じものは Cognito が断る。
- パスワード：8 文字以上。
- 一時停止：Cognito の利用者を無効にし、配ったトークンも取り消す。さらに、API も利用者の記録の「停止中」を見て、ログインが残っていても 401 で断る。

## 4. リアルタイムの流れ

```mermaid
sequenceDiagram
  participant B as 受け取る人の画面
  participant API as API（Lambda）
  participant WS as WebSocket API
  participant WF as 接続の受付（Lambda）
  participant CT as Connections テーブル
  actor S as 投稿する人
  B->>API: POST /realtime/ticket（トークン付き）
  API->>CT: 入場券を保存（60 秒・1 回きり）
  API-->>B: 入場券
  B->>WS: 接続（?ticket=入場券）
  WS->>WF: $connect
  WF->>CT: 入場券を使用済みにする
  WF->>WF: 接続元のサイトと、停止中でないかを確かめる
  WF->>CT: 接続番号 ↔ 利用者 を保存（3 時間で自動的に消える）
  S->>API: POST /channels/:id/messages
  API->>API: 保存し、チャンネルの参加者を調べる
  API->>CT: 参加者の接続番号を探す
  API->>WS: 各接続へ「新しいメッセージ」を送る
  WS-->>B: 知らせ
```

- 入場券を使う理由：WebSocket はつなぐときに URL しか送れない。ログインのトークンをそのまま URL に載せると、記録などに残るおそれがあるため、短い間だけ有効な使い捨ての券に替える。WebSocket API のアクセスログも取らない。
- 接続を保つ：画面は 4 分ごとに ping を送る（AWS は、何も流れない接続を約 10 分で切るため）。
- 切れたとき：1 秒、2 秒、4 秒…と間をあけながら（最大 30 秒）、入場券をもらい直してつなぎ直す。
- 停止・削除した人：サーバーがその人の接続を切る。
- 知らせの種類：投稿・編集・削除、リアクション、スレッドの返信、チャンネルの参加者の増減、利用者の変化。

## 5. データの持ち方（DynamoDB）

### 5.1 Main テーブル（1 つの表にすべてを入れる）

| PK（区分）         | SK（並び）       | 中身                                                         |
| ------------------ | ---------------- | ------------------------------------------------------------ |
| `USER#<id>`        | `PROFILE`        | 利用者（表示名・メールアドレス・権限・ユーザーID・停止中か） |
| `EMAIL#<メール>`   | `USER`           | メールアドレスの重複を防ぐ                                   |
| `USER#<id>`        | `MEMBEROF#<cid>` | 参加しているチャンネル                                       |
| `USER#<id>`        | `READ#<cid>`     | そのチャンネルを最後に読んだ位置                             |
| `USER#<id>`        | `MENTION#<mid>`  | 自分へのメンション                                           |
| `CHANNEL#<id>`     | `META`           | チャンネル（名前・説明・公開か・作った人）                   |
| `CHANNEL#<id>`     | `MEMBER#<uid>`   | 参加者                                                       |
| `CHANNELNAME#<名>` | `CHANNEL`        | チャンネル名の重複を防ぐ                                     |
| `MSG#<id>`         | `MSG`            | メッセージ（本文・投稿者・リアクション・返信数など）         |
| `AUDIT`            | `<id>`           | 操作の記録（1 年で自動的に消える）                           |

| 索引 | キー                                                   | 使いみち                                       |
| ---- | ------------------------------------------------------ | ---------------------------------------------- |
| GSI1 | `CH#<cid>`（チャンネル直下）または `TH#<親id>`（返信） | チャンネルとスレッドのメッセージを時刻順に読む |
| GSI2 | `CHALL#<cid>`（返信も含む）                            | 検索                                           |

- ID は、時刻順に並ぶ 26 文字の文字列にしている。そのため、ID の順に並べれば時刻の順になる。未読の数は「最後に読んだ位置より後の ID」を数えて出す。
- メンションは本文の中に `<@利用者ID>` の形で保存し、画面で `@表示名` に置き換えて出す。表示名が変わっても、正しい人を指し続けるためである。
- 削除保護・ポイントインタイムリカバリ（35 日）を有効にし、AWS の構成を消してもこの表は残す。

### 5.2 Connections テーブル

| PK            | SK            | 中身                            | 期限   |
| ------------- | ------------- | ------------------------------- | ------ |
| `TICKET#<券>` | `META`        | 入場券（利用者）                | 60 秒  |
| `CONN#<接続>` | `META`        | 接続番号 → 利用者               | 3 時間 |
| `USER#<id>`   | `CONN#<接続>` | 利用者 → 接続番号（配信に使う） | 3 時間 |

期限（ttl）が来た行は DynamoDB が自動で消す。この表は消えても困らない（つなぎ直せば作り直される）。

## 6. API の一覧

すべて `/health` 以外はログインが必要。「確かめること」は `ChatService` が行う。

| 方法   | パス                                                 | 内容                             | 確かめること                                            |
| ------ | ---------------------------------------------------- | -------------------------------- | ------------------------------------------------------- |
| GET    | `/health`                                            | 死活確認                         | なし（ログイン不要）                                    |
| GET    | `/me`                                                | 自分の情報                       |                                                         |
| GET    | `/users`                                             | 利用者の一覧（メンションの候補） | メールアドレスは返さない                                |
| POST   | `/realtime/ticket`                                   | リアルタイムの入場券             |                                                         |
| GET    | `/admin/users`                                       | 利用者の一覧（管理用）           | 管理者だけ                                              |
| POST   | `/admin/users`                                       | 招待                             | 管理者だけ                                              |
| DELETE | `/admin/users/:userId`                               | 削除                             | 管理者だけ。自分は消せない                              |
| POST   | `/admin/users/:userId/suspend`                       | 一時停止                         | 管理者だけ。自分は止められない                          |
| POST   | `/admin/users/:userId/reactivate`                    | 再開                             | 管理者だけ                                              |
| GET    | `/admin/audit`                                       | 操作の記録                       | 管理者だけ                                              |
| GET    | `/channels`                                          | チャンネルの一覧                 | 非公開は参加者にだけ見える                              |
| POST   | `/channels`                                          | 作成                             | 名前の重複                                              |
| POST   | `/channels/:channelId/join`                          | 参加                             | 公開チャンネルだけ                                      |
| POST   | `/channels/:channelId/leave`                         | 退出                             | `#general` は不可                                       |
| GET    | `/channels/:channelId/members`                       | 参加者                           | 参加者だけ                                              |
| POST   | `/channels/:channelId/members`                       | 人を追加                         | 参加者だけ                                              |
| DELETE | `/channels/:channelId/members/:userId`               | 外す                             | 作った人か管理者で、参加者であること。`#general` は不可 |
| POST   | `/channels/:channelId/read`                          | 既読にする                       | 参加者だけ                                              |
| GET    | `/channels/:channelId/messages`                      | メッセージ（50 件ずつ）          | 参加者だけ                                              |
| POST   | `/channels/:channelId/messages`                      | 投稿・スレッドの返信             | 参加者だけ                                              |
| PATCH  | `/channels/:channelId/messages/:messageId`           | 編集                             | 書いた本人だけ                                          |
| DELETE | `/channels/:channelId/messages/:messageId`           | 削除                             | 書いた本人だけ                                          |
| GET    | `/channels/:channelId/messages/:messageId/replies`   | スレッドの返信                   | 参加者だけ                                              |
| POST   | `/channels/:channelId/messages/:messageId/reactions` | リアクションの付け外し           | 参加者だけ。決まった 10 種類だけ                        |
| GET    | `/mentions`                                          | 自分へのメンション               | 今参加しているチャンネルのものだけ                      |
| GET    | `/search?q=`                                         | 検索                             | 参加しているチャンネルだけ                              |

- 応答の形：成功は 200（本文がないときは 204）。入力の誤りは 400、ログインなし・停止中は 401、権限なしは 403、ないものは 404。想定外のエラーは 500 にし、ログには本文を出さない。
- API Gateway のルートは方法（GET・POST など）ごとに作る。まとめて受ける `ANY` にすると、ブラウザの下見（OPTIONS）までログインの確認に回り、401 で失敗するためである。

## 7. 操作の記録（監査ログ）

| 記録する操作                                 | 残す中身                                                     |
| -------------------------------------------- | ------------------------------------------------------------ |
| 招待・削除・一時停止・再開                   | 操作した人、相手、日時                                       |
| チャンネルの作成・参加・退出・人の追加・外す | 操作した人、相手、チャンネル（公開チャンネルなら名前）、日時 |
| メッセージの削除                             | 操作した人、チャンネル、メッセージの ID、日時                |

- **メッセージの本文は残さない**。非公開チャンネルの名前も残さず、「非公開チャンネル」とだけ出す（通信の秘密）。
- 名前は記録した時点のものを残す。あとで名前が変わったり、利用者が削除されたりしても読める。
- 1 年たつと自動的に消える（ttl）。

## 8. 安全のための設定

| 対象      | 設定                                                                                                                                            |
| --------- | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| 画面      | CSP（読み込みとつなぐ先を、自分のサイト・API・Cognito に限る）、HSTS、フレームへの埋め込み禁止、検索エンジンに載せない                          |
| S3        | 直接は公開しない（CloudFront からだけ読める）                                                                                                   |
| API       | 自分の画面以外のサイトからの呼び出しを断る（CORS）。受付の上限：毎秒 100 件（瞬間 200 件）                                                      |
| WebSocket | 入場券が必要。接続元のサイトを確かめる。受付の上限：毎秒 50 件（瞬間 100 件）。アクセスログなし                                                 |
| Cognito   | 自分で登録できない。利用者がいるかどうかを、エラーの違いから推測させない。Lambda に与える権限は、招待・削除・停止と再開・ログインの取り消しだけ |
| ログ      | メッセージの本文を出さない。エラーのときも、場所（スタック）だけを出す                                                                          |

## 9. 公開の手順（概要）

1. `cdk diff` で、作る・変わる・消える部品を確かめる
2. `cdk deploy` で AWS に部品を作る
3. `node infra/deploy-web.mjs` で画面を作って S3 に上げ、CloudFront の古い控えを消す
4. 続けて公開後の確認（smoke）を流す：画面・ヘッダー・API・WebSocket の 14 項目を、データを作らずに確かめる
5. 最初の管理者を作る（`bootstrap-admin`）

いずれも AWS に書き込む操作なので、毎回、顧客（利用者）の確認を取ってから行う。

## 10. 裏側を Render にした形

講師の提案を受けて、「画面とログインは AWS、API・リアルタイム・データは Render」という形も作った。全部 AWS の形（1〜9 章）も残しており、どちらでも公開できる。

```mermaid
flowchart LR
  user["社員のブラウザ"]
  subgraph AWS["AWS 東京リージョン（スタック SlackChatRender）"]
    cf["CloudFront + S3<br/>画面"]
    cognito["Cognito<br/>ログイン"]
    iamUser["IAM ユーザー<br/>Cognito の 5 操作だけ"]
  end
  subgraph Render["Render シンガポール（render.yaml）"]
    web["Web サービス（Node.js 1 台）<br/>API と WebSocket"]
    db[("PostgreSQL")]
  end
  user -->|画面を開く| cf
  user -->|ログイン| cognito
  user -->|"API（ID トークン付き）・WebSocket"| web
  web --> db
  web -->|"トークンの確認（公開鍵）"| cognito
  web -->|"招待・停止・削除（IAM ユーザーのキー）"| cognito
```

### 10.1 全部 AWS の形との違い

`ChatService`（権限の確認）と `router.ts`（URL の対応）は同じものを使い、差し込む部品だけを替えている（2 章）。

| 役目                     | 全部 AWS の形                     | 裏側を Render にした形                                      |
| ------------------------ | --------------------------------- | ----------------------------------------------------------- |
| 保存先                   | DynamoDB（`DynamoRepository`）    | PostgreSQL（`PostgresRepository`）                          |
| ログインの確認           | API Gateway の JWT オーソライザー | サーバーが ID トークンを確かめる（`aws-jwt-verify`）        |
| CORS・回数の制限         | API Gateway                       | サーバーで行う（IP ごとに毎秒 10 回・瞬間 40 回）           |
| リアルタイム             | API Gateway WebSocket ＋ Lambda   | 同じサーバーの中の WebSocket（`LocalNotifier`）             |
| 入場券                   | DynamoDB（Connections）           | サーバーのメモリ（60 秒・1 回きりは同じ）                   |
| 招待・停止・削除         | Lambda の IAM ロール              | 専用の IAM ユーザーのアクセスキー                           |
| 操作の記録の削除（1 年） | DynamoDB の ttl                   | 起動時と 1 日ごとに古いものを消す                           |
| 最初の管理者             | `bootstrap-admin`（手元から）     | 環境変数 `BOOTSTRAP_ADMIN_EMAIL`（利用者が 0 人のときだけ） |

### 10.2 PostgreSQL の表

| 表         | 中身                                         | 主な索引                          |
| ---------- | -------------------------------------------- | --------------------------------- |
| users      | 利用者（メールアドレス・ユーザーID は一意）  | id                                |
| channels   | チャンネル（名前は一意）                     | id                                |
| members    | 参加（チャンネル × 利用者）                  | (channel_id, user_id)、user_id    |
| messages   | メッセージ。リアクションとメンションは jsonb | (channel_id, id)、(parent_id, id) |
| last_reads | 最後に読んだ位置                             | (user_id, channel_id)             |
| mentions   | 自分へのメンション                           | (user_id, message_id)             |
| audit      | 操作の記録                                   | id、at                            |

- ID は時刻順に並ぶ文字列なので、`COLLATE "C"`（文字コードの順）で比べ、言語ごとの並べ方に左右されないようにしている。
- リアクションの付け外しは行をロックして、返信数の増減は 1 文の更新で行い、同時に押されても数がずれないようにしている。
- 検索は `strpos` を使い、`%` や `_` を特別な意味にしない。

### 10.3 安全のための設定

- アクセスキーは CDK では作らない。テンプレートや出力にキーが残らないよう、利用者が AWS の画面で作って Render の画面に直接入れる。IAM ユーザーができるのは、このユーザープールへの招待・削除・停止・再開・ログインの取り消しだけ。
- PostgreSQL は `ipAllowList: []` で、Render の中からしかつなげない。
- API は画面の URL（`WEB_ORIGIN`）からの呼び出しだけを許し、よそのサイトからは下見も本番の呼び出しも 403 にする。WebSocket も接続元を確かめる。
- 画面の CSP は、つないでよい先を Render の URL と Cognito だけにする。

### 10.4 注意点（無料プラン・構成の限界）

- **無料の PostgreSQL は作ってから 30 日で使えなくなり、さらに 14 日で中身ごと消える**。バックアップもない。試用だけに使い、本番で使うなら有料プランにする。
- 無料の Web サービスは 15 分使われないと止まり、次に開くと起きるまで 1 分ほどかかる（画面を開いている人がいれば、4 分ごとの ping で起きたまま）。
- Render に東京はなく、いちばん近いシンガポールに置く。全部 AWS の形より、1 回の通信が少し遅い。
- サーバーは 1 台を前提にしている（リアルタイムの配信・入場券・回数の制限をメモリで持つ）。台数を増やすなら、知らせの中継と入場券を Redis などに移す必要がある。
- 全部 AWS の形は、部品が AWS の中で冗長化されている。Render の無料プランは 1 台なので、その 1 台が止まると使えない。

## 11. CI と検証環境への自動デプロイ

### 11.1 環境の分け方

| 環境     | 形                                               | 出し方                                                  |
| -------- | ------------------------------------------------ | ------------------------------------------------------- |
| 開発     | 自分の PC（`npm run dev`・`npm run dev:render`） | —                                                       |
| **検証** | 裏側を Render にした形（`SlackChatRender`）      | main に入り、CI に合格したら **自動**                   |
| 本番     | 全部 AWS の形（`SlackChat`）                     | 確認を取ってから **手で**（`cdk deploy`・`deploy-web`） |

Render の無料の PostgreSQL は 1 つのアカウントで 1 つしか動かせない。そのため、Render の形を検証環境として使い、本番は全部 AWS の形にする。

### 11.2 流れ（`.github/workflows/ci.yml`）

```
PR を出す・更新する
  └─ CI: 書き方・型・ビルド ／ 自動テスト（3 つの保存先）／ 画面のテスト  ← 並べて流す

main に入る（PR をマージする）
  └─ CI（同じもの）
       └─ すべて合格したら「検証環境へ自動デプロイ」（GitHub の staging 環境）
            1. Render の Deploy Hook に「このコミットの版を出して」と頼む（ref=コミット）
            2. Render の /health が返す版（RENDER_GIT_COMMIT）が、このコミットになるまで待つ（最大 25 分）
            3. 画面をビルドして S3 に上げ、CloudFront の控えを消す
            4. 公開後の確認（smoke）を流す。1 つでも不合格なら、この実行は失敗になる
```

- API を先に入れ替え、画面は後で上げる。新しい画面が古い API を呼ぶ時間を作らないため。
- Render 自身の自動デプロイ（`autoDeployTrigger`）は切ってある。CI に落ちた版が検証環境に出ないようにするため。
- 検証環境への自動デプロイは 1 つずつ順番に流す（`concurrency: deploy-staging`）。続けてマージしても、途中で止めない。

### 11.3 安全のための設定

- **AWS の鍵を GitHub に置かない**。GitHub Actions は OIDC の一時的な身分証で、役割 `GitHubDeploy` に 1 時間だけ入る。
- 役割を受け付けるのは `repo:<このリポジトリ>:environment:staging` だけ。staging 環境は main からしか動かせない設定にするので、PR や別のブランチからは入れない。
- 役割ができるのは、スタックの出力を読む・画面のバケットのファイルの置き換え・CloudFront の控えの削除だけ。Cognito・IAM・データには触れない。AWS の構成（`cdk deploy`）の変更は自動にせず、確認を取ってから手で行う。
- Render の Deploy Hook の URL は合言葉なので、GitHub の staging 環境の secret にだけ置く（ログでは伏せられる）。
- PR からの CI には AWS・Render の権限を渡さない（`permissions: contents: read`）。
