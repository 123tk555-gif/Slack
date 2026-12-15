import type {
  AuditPage,
  Channel,
  ChannelSummary,
  CreateChannelInput,
  InviteUserInput,
  MentionItem,
  Message,
  MessagePage,
  SearchResult,
  User,
  UserProfile,
} from '@chat/shared';
import type { AuthClient } from './auth/types.ts';

export class ApiError extends Error {
  override name = 'ApiError';
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

export type Api = ReturnType<typeof createApi>;

/**
 * apiBase：ローカルは同じ場所の /api、本番は API Gateway の URL。
 * onUnauthorized：ログインが切れた・停止されたとき。理由の文言を受け取る
 */
export function createApi(
  auth: AuthClient,
  onUnauthorized: (message: string) => void,
  apiBase = '/api',
) {
  async function request<T>(method: string, path: string, body?: unknown): Promise<T> {
    const token = await auth.getToken();
    let res: Response;
    try {
      res = await fetch(`${apiBase}${path}`, {
        method,
        headers: {
          ...(token ? { authorization: `Bearer ${token}` } : {}),
          ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
        },
        body: body !== undefined ? JSON.stringify(body) : undefined,
      });
    } catch {
      throw new ApiError(0, 'サーバーにつながりません。通信環境を確かめてください');
    }
    if (res.status === 401) {
      const data = await res.json().catch(() => null);
      const message: string = data?.error?.message ?? 'ログインし直してください';
      onUnauthorized(message);
      throw new ApiError(401, message);
    }
    if (res.status === 204) return undefined as T;
    const data = await res.json().catch(() => null);
    if (!res.ok) {
      throw new ApiError(res.status, data?.error?.message ?? 'エラーが起きました');
    }
    return data as T;
  }

  const ch = (id: string) => `/channels/${encodeURIComponent(id)}`;
  const msg = (channelId: string, id: string) =>
    `${ch(channelId)}/messages/${encodeURIComponent(id)}`;

  return {
    me: () => request<User>('GET', '/me'),
    users: () => request<UserProfile[]>('GET', '/users'),
    realtimeTicket: () => request<{ ticket: string }>('POST', '/realtime/ticket'),

    adminUsers: () => request<User[]>('GET', '/admin/users'),
    inviteUser: (input: InviteUserInput) =>
      request<{ user: User; temporaryPassword?: string }>('POST', '/admin/users', input),
    deleteUser: (userId: string) =>
      request<void>('DELETE', `/admin/users/${encodeURIComponent(userId)}`),
    suspendUser: (userId: string) =>
      request<User>('POST', `/admin/users/${encodeURIComponent(userId)}/suspend`),
    reactivateUser: (userId: string) =>
      request<User>('POST', `/admin/users/${encodeURIComponent(userId)}/reactivate`),
    audit: (before?: string) =>
      request<AuditPage>(
        'GET',
        `/admin/audit${before ? `?before=${encodeURIComponent(before)}` : ''}`,
      ),

    channels: () => request<ChannelSummary[]>('GET', '/channels'),
    createChannel: (input: CreateChannelInput) => request<Channel>('POST', '/channels', input),
    joinChannel: (id: string) => request<void>('POST', `${ch(id)}/join`),
    leaveChannel: (id: string) => request<void>('POST', `${ch(id)}/leave`),
    members: (id: string) => request<UserProfile[]>('GET', `${ch(id)}/members`),
    addMember: (id: string, userId: string) =>
      request<void>('POST', `${ch(id)}/members`, { userId }),
    removeMember: (id: string, userId: string) =>
      request<void>('DELETE', `${ch(id)}/members/${encodeURIComponent(userId)}`),
    markRead: (id: string, at: string) => request<void>('POST', `${ch(id)}/read`, { at }),

    messages: (channelId: string, before?: string) =>
      request<MessagePage>(
        'GET',
        `${ch(channelId)}/messages${before ? `?before=${encodeURIComponent(before)}` : ''}`,
      ),
    postMessage: (channelId: string, text: string, parentId: string | null = null) =>
      request<Message>('POST', `${ch(channelId)}/messages`, { text, parentId }),
    editMessage: (channelId: string, id: string, text: string) =>
      request<Message>('PATCH', msg(channelId, id), { text }),
    deleteMessage: (channelId: string, id: string) => request<void>('DELETE', msg(channelId, id)),
    replies: (channelId: string, id: string) =>
      request<{ parent: Message; replies: Message[] }>('GET', `${msg(channelId, id)}/replies`),
    toggleReaction: (channelId: string, id: string, emoji: string) =>
      request<Message>('POST', `${msg(channelId, id)}/reactions`, { emoji }),

    mentions: () => request<MentionItem[]>('GET', '/mentions'),
    search: (q: string) => request<SearchResult[]>('GET', `/search?q=${encodeURIComponent(q)}`),
  };
}
