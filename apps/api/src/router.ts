import type { ApiErrorBody, User } from '@chat/shared';
import { ZodError } from 'zod';
import { AppError } from './errors.ts';
import { ID_PATTERN } from './ids.ts';
import type { Logger } from './ports.ts';
import type { ChatService } from './service.ts';

export interface ApiRequest {
  method: string;
  /** 例：/channels/abc/messages（API のパスの先頭以降） */
  path: string;
  query: Record<string, string | undefined>;
  /** 受け取ったままの本文（JSON 文字列） */
  rawBody: string | null;
  /** ログイン中の利用者。確認できなければ null */
  actor: User | null;
}

export interface ApiResponse {
  status: number;
  body: unknown;
}

interface Context {
  actor: User;
  params: Record<string, string>;
  query: Record<string, string | undefined>;
  body: unknown;
}

type Handler = (service: ChatService, ctx: Context) => Promise<unknown>;

interface Route {
  method: string;
  pattern: RegExp;
  paramNames: string[];
  handler: Handler;
}

function route(method: string, path: string, handler: Handler): Route {
  const paramNames: string[] = [];
  const source = path
    .split('/')
    .map((part) => {
      if (!part.startsWith(':')) return part;
      paramNames.push(part.slice(1));
      return '([^/]+)';
    })
    .join('/');
  return { method, pattern: new RegExp(`^${source}$`), paramNames, handler };
}

const p = (ctx: Context, name: string) => ctx.params[name] ?? '';

const routes: Route[] = [
  route('GET', '/me', (s, c) => s.me(c.actor)),
  route('GET', '/users', (s, c) => s.listUserProfiles(c.actor)),
  route('POST', '/realtime/ticket', (s, c) => s.issueRealtimeTicket(c.actor)),

  route('GET', '/admin/users', (s, c) => s.listUsersForAdmin(c.actor)),
  route('POST', '/admin/users', (s, c) => s.inviteUser(c.actor, c.body)),
  route('DELETE', '/admin/users/:userId', (s, c) => s.deleteUser(c.actor, p(c, 'userId'))),
  route('POST', '/admin/users/:userId/suspend', (s, c) => s.suspendUser(c.actor, p(c, 'userId'))),
  route('POST', '/admin/users/:userId/reactivate', (s, c) =>
    s.reactivateUser(c.actor, p(c, 'userId')),
  ),
  route('GET', '/admin/audit', (s, c) => s.listAudit(c.actor, c.query)),

  route('GET', '/channels', (s, c) => s.listChannels(c.actor)),
  route('POST', '/channels', (s, c) => s.createChannel(c.actor, c.body)),
  route('POST', '/channels/:channelId/join', (s, c) => s.joinChannel(c.actor, p(c, 'channelId'))),
  route('POST', '/channels/:channelId/leave', (s, c) => s.leaveChannel(c.actor, p(c, 'channelId'))),
  route('GET', '/channels/:channelId/members', (s, c) => s.listMembers(c.actor, p(c, 'channelId'))),
  route('POST', '/channels/:channelId/members', (s, c) =>
    s.addMember(c.actor, p(c, 'channelId'), c.body),
  ),
  route('DELETE', '/channels/:channelId/members/:userId', (s, c) =>
    s.removeMember(c.actor, p(c, 'channelId'), p(c, 'userId')),
  ),
  route('POST', '/channels/:channelId/read', (s, c) =>
    s.markRead(c.actor, p(c, 'channelId'), c.body),
  ),

  route('GET', '/channels/:channelId/messages', (s, c) =>
    s.listMessages(c.actor, p(c, 'channelId'), c.query),
  ),
  route('POST', '/channels/:channelId/messages', (s, c) =>
    s.postMessage(c.actor, p(c, 'channelId'), c.body),
  ),
  route('PATCH', '/channels/:channelId/messages/:messageId', (s, c) =>
    s.editMessage(c.actor, p(c, 'channelId'), p(c, 'messageId'), c.body),
  ),
  route('DELETE', '/channels/:channelId/messages/:messageId', (s, c) =>
    s.deleteMessage(c.actor, p(c, 'channelId'), p(c, 'messageId')),
  ),
  route('GET', '/channels/:channelId/messages/:messageId/replies', (s, c) =>
    s.listReplies(c.actor, p(c, 'channelId'), p(c, 'messageId')),
  ),
  route('POST', '/channels/:channelId/messages/:messageId/reactions', (s, c) =>
    s.toggleReaction(c.actor, p(c, 'channelId'), p(c, 'messageId'), c.body),
  ),

  route('GET', '/mentions', (s, c) => s.listMentions(c.actor)),
  route('GET', '/search', (s, c) => s.search(c.actor, c.query)),
];

function errorResponse(status: number, code: string, message: string): ApiResponse {
  const body: ApiErrorBody = { error: { code, message } };
  return { status, body };
}

/**
 * 1件のリクエストを処理する。ログには利用者の内容（本文・検索語など）を出さない。
 */
export async function handleApiRequest(
  service: ChatService,
  request: ApiRequest,
  logger: Logger,
): Promise<ApiResponse> {
  const path = request.path.replace(/\/+$/, '') || '/';
  // 公開後の確かめ用。ログインなしで Lambda まで届くかだけを返す（データは読まない）
  if (path === '/health' && request.method === 'GET') return { status: 200, body: { ok: true } };
  const candidates = routes.filter((r) => r.pattern.test(path));
  if (candidates.length === 0) return errorResponse(404, 'not_found', '見つかりません');
  const matched = candidates.find((r) => r.method === request.method);
  if (!matched) return errorResponse(405, 'method_not_allowed', 'この方法では使えません');

  if (!request.actor) return errorResponse(401, 'unauthorized', 'ログインしてください');
  // 一時停止された人は、ログインが残っていても使えない
  if (request.actor.suspended) {
    return errorResponse(
      401,
      'suspended',
      'このアカウントは停止されています。管理者に連絡してください',
    );
  }

  const values = matched.pattern.exec(path)?.slice(1) ?? [];
  const params: Record<string, string> = {};
  for (const [i, name] of matched.paramNames.entries()) {
    const value = decodeURIComponent(values[i] ?? '');
    if (!ID_PATTERN.test(value)) return errorResponse(400, 'bad_request', 'ID の形式が不正です');
    params[name] = value;
  }

  let body: unknown = undefined;
  if (request.rawBody) {
    try {
      body = JSON.parse(request.rawBody);
    } catch {
      return errorResponse(400, 'bad_request', '本文が JSON ではありません');
    }
  }

  try {
    const result = await matched.handler(service, {
      actor: request.actor,
      params,
      query: request.query,
      body,
    });
    return result === undefined ? { status: 204, body: null } : { status: 200, body: result };
  } catch (error) {
    if (error instanceof AppError) return errorResponse(error.status, error.code, error.message);
    if (error instanceof ZodError) {
      const first = error.issues[0];
      const field = first?.path.join('.') || '入力';
      return errorResponse(400, 'bad_request', `${field}: ${first?.message ?? '不正な値です'}`);
    }
    logger.error('unhandled_error', {
      route: `${matched.method} ${matched.pattern.source}`,
      name: error instanceof Error ? error.name : 'unknown',
      // エラーの文言には利用者の内容が混ざりうるので、コードの場所（at の行）だけを残す
      stack:
        error instanceof Error
          ? (error.stack ?? '')
              .split('\n')
              .filter((line) => line.trimStart().startsWith('at '))
              .join('\n')
          : '',
    });
    return errorResponse(500, 'internal', 'サーバーでエラーが起きました');
  }
}
