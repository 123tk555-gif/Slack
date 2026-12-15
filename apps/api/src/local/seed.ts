import { mentionToken } from '@chat/shared';
import type { ChatService } from '../service.ts';
import type { LocalIdentity } from './identity.ts';

/** ローカル開発専用の初期パスワード。本番では使わない */
export const DEV_PASSWORD = 'password123';

export const DEV_USERS = [
  { loginId: 'admin', email: 'admin@example.com', displayName: '管理者' },
  { loginId: 'tanaka', email: 'tanaka@example.com', displayName: '田中' },
  { loginId: 'sato', email: 'sato@example.com', displayName: '佐藤' },
] as const;

/** 画面を触ってすぐ試せるよう、利用者・チャンネル・メッセージを用意する */
export async function seed(service: ChatService, identity: LocalIdentity) {
  if (process.env.SEED === '0') return;

  const [adminInput, ...memberInputs] = DEV_USERS;
  const { user: admin, general } = await service.bootstrap(adminInput);
  identity.setCredentials(admin.id, adminInput.loginId, DEV_PASSWORD);
  await service.syncLoginId(admin, adminInput.loginId);

  const members = [];
  for (const input of memberInputs) {
    const { user } = await service.inviteUser(admin, input);
    identity.setCredentials(user.id, input.loginId, DEV_PASSWORD);
    members.push(await service.syncLoginId(user, input.loginId));
  }
  const [tanaka, sato] = members as [(typeof members)[0], (typeof members)[0]];

  const welcome = await service.postMessage(admin, general.id, {
    text: 'ようこそ！ここは全員が参加するチャンネルです。',
  });
  await service.postMessage(tanaka, general.id, {
    text: 'よろしくお願いします',
    parentId: welcome.id,
  });
  await service.toggleReaction(sato, general.id, welcome.id, { emoji: '👍' });

  const dev = await service.createChannel(tanaka, {
    name: '開発',
    description: '開発チームの連絡用',
    visibility: 'public',
  });
  await service.joinChannel(sato, dev.id);
  await service.postMessage(tanaka, dev.id, {
    text: `${mentionToken(sato.id)} 明日のレビューの時間を決めましょう`,
  });

  const secret = await service.createChannel(sato, {
    name: '企画-非公開',
    description: '招待した人だけが見られます',
    visibility: 'private',
  });
  await service.postMessage(sato, secret.id, { text: '新企画のメモ' });

  console.log('ローカル用の初期データを作りました（SEED=0 で無効化）');
  for (const { loginId } of DEV_USERS) console.log(`  ユーザーID ${loginId} / ${DEV_PASSWORD}`);
}
