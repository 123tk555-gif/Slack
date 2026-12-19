import { expect, test, type Browser, type Page } from '@playwright/test';

const DEV_PASSWORD = 'password123';

async function login(page: Page, name: string, password = DEV_PASSWORD) {
  await page.goto('/');
  await page.getByLabel('ユーザーID（はじめての方は招待コード）').fill(name);
  await page.getByLabel('パスワード', { exact: true }).fill(password);
  await page.getByRole('button', { name: 'ログイン' }).click();
}

async function newUserPage(browser: Browser) {
  const context = await browser.newContext();
  return context.newPage();
}

const sidebar = (page: Page) => page.getByRole('navigation', { name: 'チャンネルとメニュー' });
const channelButton = (page: Page, name: string) =>
  sidebar(page).getByRole('button', { name: new RegExp(name) });

test('招待からリアルタイムのやり取り・スレッド・リアクション・未読・検索まで', async ({
  browser,
}) => {
  const suffix = Date.now().toString(36);
  const email = `new-${suffix}@example.com`;
  const channelName = `e2e-${suffix}`;

  // 1. 管理者が社員を招待する
  const admin = await newUserPage(browser);
  await login(admin, 'admin');
  await sidebar(admin).getByRole('button', { name: '利用者の管理' }).click();
  await admin.getByLabel('メールアドレス').fill(email);
  await admin.getByLabel('表示名').fill(`新人${suffix}`);
  await admin.getByRole('button', { name: '招待する' }).click();
  const notice = await admin.getByRole('status').filter({ hasText: '仮パスワード' }).textContent();
  const inviteCode = /招待コード：(\S+)/.exec(notice ?? '')?.[1];
  const temporaryPassword = /仮パスワード：(\S+?)（/.exec(notice ?? '')?.[1];
  expect(inviteCode).toMatch(/^inv-/);
  expect(temporaryPassword).toBeTruthy();

  // 2. 招待された人は、メールアドレスではログインできない
  const newbie = await newUserPage(browser);
  await login(newbie, email, temporaryPassword);
  await expect(newbie.getByRole('alert')).toHaveText('ユーザーIDかパスワードが違います');

  // 3. 招待コードと仮パスワードでログインし、自分のユーザーID とパスワードを決める
  const loginId = `new.${suffix}`;
  await login(newbie, inviteCode!, temporaryPassword);
  await expect(newbie.getByText('はじめてのログインです')).toBeVisible();
  await newbie.getByLabel('ユーザーID', { exact: true }).fill('admin');
  await newbie.getByLabel('新しいパスワード', { exact: true }).fill('my-password-1');
  await newbie.getByLabel('新しいパスワード（確認）').fill('my-password-1');
  await newbie.getByRole('button', { name: 'ユーザーID とパスワードを決めて始める' }).click();
  await expect(newbie.getByRole('alert')).toHaveText('このユーザーIDはすでに使われています');
  await newbie.getByLabel('ユーザーID', { exact: true }).fill(loginId);
  await newbie.getByRole('button', { name: 'ユーザーID とパスワードを決めて始める' }).click();
  await expect(newbie.getByRole('heading', { name: /general/ })).toBeVisible();

  // 4. ログアウトして、決めたユーザーID で入り直せる。管理者の一覧にも ID が出る
  await sidebar(newbie).getByRole('button', { name: 'ログアウト' }).click();
  await login(newbie, loginId, 'my-password-1');
  await expect(newbie.getByRole('heading', { name: /general/ })).toBeVisible();
  await admin.reload();
  await sidebar(admin).getByRole('button', { name: '利用者の管理' }).click();
  await expect(admin.getByRole('cell', { name: loginId })).toBeVisible();

  // 5. 田中さんが公開チャンネルを作る
  const tanaka = await newUserPage(browser);
  await login(tanaka, 'tanaka');
  await sidebar(tanaka).getByRole('button', { name: '＋ チャンネルを作る' }).click();
  await tanaka.getByLabel('名前').fill(channelName);
  await tanaka.getByRole('button', { name: '作る', exact: true }).click();
  await expect(tanaka.getByRole('heading', { name: new RegExp(channelName) })).toBeVisible();

  // 4. 新人さんがチャンネルを探して参加する
  await sidebar(newbie).getByRole('button', { name: 'チャンネルを探す' }).click();
  await newbie
    .getByRole('listitem')
    .filter({ hasText: channelName })
    .getByRole('button', { name: '参加する' })
    .click();
  await expect(newbie.getByRole('heading', { name: new RegExp(channelName) })).toBeVisible();

  // 5. 新人さんが田中さんにメンションして投稿 → 田中さんの画面にすぐ出る
  const box = newbie.getByRole('combobox', { name: `#${channelName} へのメッセージ` });
  await box.fill('@田');
  await newbie.getByRole('option', { name: '@田中' }).click();
  await box.press('End');
  await box.pressSequentially('レビューをお願いします');
  await box.press('Enter');
  const tanakaLog = tanaka.getByRole('log', { name: `#${channelName} のメッセージ` });
  await expect(tanakaLog.getByText('レビューをお願いします')).toBeVisible();
  await expect(tanakaLog.locator('.mention.me')).toHaveText('@田中');

  // 6. 田中さんがスレッドで返信 → 新人さんの画面に返信数が出る
  await tanakaLog.getByRole('article').filter({ hasText: 'レビューをお願いします' }).hover();
  await tanaka.getByRole('button', { name: 'スレッドで返信' }).click();
  const reply = tanaka.getByRole('combobox', { name: 'スレッドに返信' });
  await reply.fill('了解です');
  await reply.press('Enter');
  await expect(newbie.getByRole('button', { name: /返信 1 件/ })).toBeVisible();

  // 7. 田中さんがリアクション → 新人さんの画面に出る
  const tanakaMessage = tanakaLog
    .getByRole('article')
    .filter({ hasText: 'レビューをお願いします' });
  await tanakaMessage.hover();
  await tanakaMessage.getByRole('button', { name: 'リアクションする' }).click();
  await tanakaMessage.getByRole('button', { name: '🎉 を付ける' }).click();
  await expect(newbie.getByRole('button', { name: /🎉 1 人（田中）/ })).toBeVisible();

  // 8. 別のチャンネルを見ている間の投稿は未読になり、開くと消える
  await channelButton(tanaka, 'general').click();
  const newbieBox = newbie.getByRole('combobox', { name: `#${channelName} へのメッセージ` });
  await newbieBox.fill(`追加の連絡です ${suffix}`);
  await newbieBox.press('Enter');
  const unread = channelButton(tanaka, channelName);
  await expect(unread).toHaveClass(/unread/);
  await expect(unread.getByLabel(/未読 1 件/)).toBeVisible();
  await unread.click();
  await expect(unread).not.toHaveClass(/unread/);

  // 9. 検索
  await sidebar(tanaka)
    .getByRole('searchbox', { name: 'メッセージを検索' })
    .fill(`追加の連絡です ${suffix}`);
  await sidebar(tanaka).getByRole('searchbox', { name: 'メッセージを検索' }).press('Enter');
  await expect(
    tanaka.getByRole('heading', { name: `「追加の連絡です ${suffix}」の検索結果` }),
  ).toBeVisible();
  await expect(
    tanaka.getByRole('button', { name: new RegExp(`追加の連絡です ${suffix}`) }),
  ).toBeVisible();
});

test('管理者でも、参加していない非公開チャンネルは見えず、検索にも出ない', async ({ browser }) => {
  // 初期データで、佐藤さんが「企画-非公開」に「新企画のメモ」を投稿している
  const admin = await newUserPage(browser);
  await login(admin, 'admin');
  await expect(admin.getByRole('heading', { name: /general/ })).toBeVisible();
  await expect(channelButton(admin, '企画-非公開')).toHaveCount(0);

  await sidebar(admin).getByRole('button', { name: 'チャンネルを探す' }).click();
  await expect(admin.getByRole('dialog').getByText('企画-非公開')).toHaveCount(0);
  await admin.getByRole('dialog').getByRole('button', { name: '閉じる' }).click();

  const search = sidebar(admin).getByRole('searchbox', { name: 'メッセージを検索' });
  await search.fill('新企画');
  await search.press('Enter');
  await expect(admin.getByText('見つかりませんでした。')).toBeVisible();

  const sato = await newUserPage(browser);
  await login(sato, 'sato');
  await expect(channelButton(sato, '企画-非公開')).toBeVisible();
});

test('日本語入力の変換を確定する Enter では送信しない', async ({ page }) => {
  await login(page, 'sato');
  const box = page.getByRole('combobox', { name: /へのメッセージ/ });
  await box.fill('変換中の文字');
  // 変換中（isComposing）の Enter を再現する
  await box.dispatchEvent('keydown', { key: 'Enter', isComposing: true, keyCode: 229 });
  await expect(box).toHaveValue('変換中の文字');
});

test('メンションを選んだ直後に続けて打っても、文字の順番が崩れない', async ({ page }) => {
  // 遅い PC（GitHub Actions など）を再現するため、画面の描き替え（requestAnimationFrame）を遅らせる
  await page.addInitScript(() => {
    window.requestAnimationFrame = (callback) =>
      window.setTimeout(() => callback(performance.now()), 300);
  });
  await login(page, 'sato');
  const box = page.getByRole('combobox', { name: /へのメッセージ/ });
  await box.fill('@田');
  await page.getByRole('option', { name: '@田中' }).click();
  // 1 文字ずつ間を空けて打ち、途中で描き替えが入るようにする
  await box.pressSequentially('レビュー', { delay: 200 });
  await expect(box).toHaveValue('@田中 レビュー');
});

/** 管理者が招待し、本人が初回ログインで ID を決めるところまで。新しい人のページを返す */
async function inviteAndSetUp(browser: Browser, admin: Page, loginId: string, name: string) {
  await sidebar(admin).getByRole('button', { name: '利用者の管理' }).click();
  await admin.getByLabel('メールアドレス').fill(`${loginId}@example.com`);
  await admin.getByLabel('表示名').fill(name);
  await admin.getByRole('button', { name: '招待する' }).click();
  const notice = await admin.getByRole('status').filter({ hasText: '仮パスワード' }).textContent();
  const inviteCode = /招待コード：(\S+)/.exec(notice ?? '')![1]!;
  const temporaryPassword = /仮パスワード：(\S+?)（/.exec(notice ?? '')![1]!;

  const page = await newUserPage(browser);
  await login(page, inviteCode, temporaryPassword);
  await page.getByLabel('ユーザーID', { exact: true }).fill(loginId);
  await page.getByLabel('新しいパスワード', { exact: true }).fill('my-password-1');
  await page.getByLabel('新しいパスワード（確認）').fill('my-password-1');
  await page.getByRole('button', { name: 'ユーザーID とパスワードを決めて始める' }).click();
  await expect(page.getByRole('heading', { name: /general/ })).toBeVisible();
  return page;
}

test('チャンネルから外す・アカウントの一時停止と再開・操作の記録', async ({ browser }) => {
  const suffix = Date.now().toString(36);
  const loginId = `kick.${suffix}`;
  const name = `外す${suffix}`;
  const channelName = `kick-${suffix}`;

  const admin = await newUserPage(browser);
  await login(admin, 'admin');
  admin.on('dialog', (d) => void d.accept());
  const member = await inviteAndSetUp(browser, admin, loginId, name);

  // 1. 田中さんがチャンネルを作り、新しい人が参加する
  const tanaka = await newUserPage(browser);
  tanaka.on('dialog', (d) => void d.accept());
  await login(tanaka, 'tanaka');
  await sidebar(tanaka).getByRole('button', { name: '＋ チャンネルを作る' }).click();
  await tanaka.getByLabel('名前').fill(channelName);
  await tanaka.getByRole('button', { name: '作る', exact: true }).click();
  await expect(tanaka.getByRole('heading', { name: new RegExp(channelName) })).toBeVisible();

  await sidebar(member).getByRole('button', { name: 'チャンネルを探す' }).click();
  await member
    .getByRole('listitem')
    .filter({ hasText: channelName })
    .getByRole('button', { name: '参加する' })
    .click();
  await expect(channelButton(member, channelName)).toBeVisible();

  // 2. 作った田中さんが外す → 外された人の一覧からすぐ消える
  await tanaka.getByRole('button', { name: '参加者 2 人' }).click();
  await tanaka
    .getByRole('dialog')
    .getByRole('listitem')
    .filter({ hasText: name })
    .getByRole('button', { name: '外す' })
    .click();
  await expect(tanaka.getByRole('dialog').getByText(name)).toHaveCount(0);
  await expect(member.getByText(`#${channelName} から外れました`)).toBeVisible();
  await expect(channelButton(member, channelName)).toHaveCount(0);

  // 3. 管理者が一時停止 → その人はすぐログイン画面に戻され、入り直せない
  await admin.reload();
  await sidebar(admin).getByRole('button', { name: '利用者の管理' }).click();
  const row = admin.getByRole('row').filter({ hasText: loginId });
  await row.getByRole('button', { name: '停止' }).click();
  await expect(row.getByText('停止中')).toBeVisible();
  await expect(member.getByLabel('ユーザーID（はじめての方は招待コード）')).toBeVisible();
  await login(member, loginId, 'my-password-1');
  await expect(member.getByRole('alert')).toContainText('停止されています');

  // 4. 再開すると、また入れる
  await row.getByRole('button', { name: '再開' }).click();
  await expect(row.getByText('利用中')).toBeVisible();
  await login(member, loginId, 'my-password-1');
  await expect(member.getByRole('heading', { name: /general/ })).toBeVisible();

  // 5. 操作の記録に残っている（本文は記録しない）
  await admin.getByRole('tab', { name: '操作の記録' }).click();
  const log = admin.getByRole('tabpanel');
  await expect(log.getByText(`${name}さんの停止を解除`)).toBeVisible();
  await expect(log.getByText(`${name}さんを一時停止`)).toBeVisible();
  await expect(log.getByText(`${name}さんを#${channelName}から外す`)).toBeVisible();
  await expect(log.getByText(`#${channelName}を作成`).first()).toBeVisible();
});

test('一般の人には、利用者の管理が出ない', async ({ page }) => {
  await login(page, 'sato');
  await expect(page.getByRole('heading', { name: /general/ })).toBeVisible();
  await expect(sidebar(page).getByRole('button', { name: '利用者の管理' })).toHaveCount(0);
});

test('スマートフォンの幅では、メニューからチャンネルを選ぶ', async ({ browser }) => {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const page = await context.newPage();
  await login(page, 'sato');
  await expect(page.getByRole('heading', { name: /general/ })).toBeVisible();

  // 閉じている間、サイドバーは見えない（画面を狭めない）
  const menu = page.getByRole('button', { name: 'メニュー' });
  await expect(sidebar(page)).toBeHidden();
  await menu.click();
  await expect(menu).toHaveAttribute('aria-expanded', 'true');
  await channelButton(page, '開発').click();

  // 選ぶとメニューは閉じ、チャンネルが本文の幅いっぱいに出る
  await expect(page.getByRole('heading', { name: /開発/ })).toBeVisible();
  await expect(sidebar(page)).toBeHidden();
  const log = page.getByRole('log', { name: '#開発 のメッセージ' });
  const box = await log.boundingBox();
  expect(box?.width).toBeGreaterThan(350);

  // 自分へのメンションは、文の中に並んで出る（行を分けない）
  const mention = log.locator('.mention.me').first();
  await expect(mention).toHaveCSS('display', 'inline');

  // Esc でも閉じられる
  await menu.click();
  await expect(sidebar(page)).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(sidebar(page)).toBeHidden();
});
