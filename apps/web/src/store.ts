import type { ChannelSummary, Message, MessagePage, User, UserProfile } from '@chat/shared';
import type { ConnectionState } from './realtime.ts';

export type View =
  | { kind: 'channel'; channelId: string }
  | { kind: 'mentions' }
  | { kind: 'search'; query: string }
  | { kind: 'admin' };

export interface ChannelMessages {
  items: Message[];
  nextCursor: string | null;
}

export interface ThreadState {
  channelId: string;
  parentId: string;
  parent: Message | null;
  replies: Message[];
}

export interface ChatState {
  me: User;
  users: Record<string, UserProfile>;
  channels: ChannelSummary[];
  view: View | null;
  messages: Record<string, ChannelMessages>;
  thread: ThreadState | null;
  connection: ConnectionState;
}

export type Action =
  | { type: 'channels/loaded'; channels: ChannelSummary[] }
  | { type: 'users/loaded'; users: UserProfile[] }
  | { type: 'view/set'; view: View }
  | { type: 'messages/loaded'; channelId: string; page: MessagePage; older: boolean }
  | { type: 'thread/open'; channelId: string; parentId: string }
  | { type: 'thread/loaded'; parent: Message; replies: Message[] }
  | { type: 'thread/close' }
  | { type: 'message/upsert'; message: Message }
  | { type: 'message/remove'; message: Message }
  | { type: 'channel/unread'; channelId: string; mention: boolean }
  | { type: 'channel/read'; channelId: string }
  | { type: 'connection'; state: ConnectionState };

export function initialState(me: User): ChatState {
  return {
    me,
    users: { [me.id]: { id: me.id, displayName: me.displayName } },
    channels: [],
    view: null,
    messages: {},
    thread: null,
    connection: 'connecting',
  };
}

const byId = (a: Message, b: Message) => a.id.localeCompare(b.id);

/** 同じ ID があれば置き換え、なければ追加して時刻順に並べる */
function upsert(list: Message[], message: Message): Message[] {
  const index = list.findIndex((m) => m.id === message.id);
  if (index === -1) return [...list, message].sort(byId);
  const next = [...list];
  next[index] = message;
  return next;
}

export function reducer(state: ChatState, action: Action): ChatState {
  switch (action.type) {
    case 'channels/loaded':
      return { ...state, channels: action.channels };

    case 'users/loaded':
      return {
        ...state,
        users: Object.fromEntries(action.users.map((u) => [u.id, u])),
      };

    case 'view/set':
      return { ...state, view: action.view };

    case 'messages/loaded': {
      const current = state.messages[action.channelId];
      // 古いページは先頭に足す。最新ページは丸ごと置き換える
      const items =
        action.older && current
          ? [...action.page.messages, ...current.items]
          : action.page.messages;
      return {
        ...state,
        messages: {
          ...state.messages,
          [action.channelId]: { items, nextCursor: action.page.nextCursor },
        },
      };
    }

    case 'thread/open':
      return {
        ...state,
        thread: {
          channelId: action.channelId,
          parentId: action.parentId,
          parent: null,
          replies: [],
        },
      };

    case 'thread/loaded':
      if (state.thread?.parentId !== action.parent.id) return state;
      return {
        ...state,
        thread: { ...state.thread, parent: action.parent, replies: action.replies },
      };

    case 'thread/close':
      return { ...state, thread: null };

    case 'message/upsert': {
      const { message } = action;
      let { messages, thread } = state;
      if (message.parentId === null) {
        const current = messages[message.channelId];
        if (current) {
          messages = {
            ...messages,
            [message.channelId]: { ...current, items: upsert(current.items, message) },
          };
        }
        if (thread?.parentId === message.id) thread = { ...thread, parent: message };
      } else if (thread?.parentId === message.parentId) {
        thread = { ...thread, replies: upsert(thread.replies, message) };
      }
      return { ...state, messages, thread };
    }

    case 'message/remove': {
      const { message } = action;
      let { messages, thread } = state;
      const current = messages[message.channelId];
      if (current) {
        messages = {
          ...messages,
          [message.channelId]: {
            ...current,
            items: current.items.filter((m) => m.id !== message.id),
          },
        };
      }
      if (thread?.parentId === message.id) thread = null;
      else if (thread)
        thread = { ...thread, replies: thread.replies.filter((m) => m.id !== message.id) };
      return { ...state, messages, thread };
    }

    case 'channel/unread':
      return {
        ...state,
        channels: state.channels.map((c) =>
          c.id === action.channelId
            ? {
                ...c,
                unreadCount: Math.min(c.unreadCount + 1, 99),
                hasUnreadMention: c.hasUnreadMention || action.mention,
              }
            : c,
        ),
      };

    case 'channel/read':
      return {
        ...state,
        channels: state.channels.map((c) =>
          c.id === action.channelId ? { ...c, unreadCount: 0, hasUnreadMention: false } : c,
        ),
      };

    case 'connection':
      return { ...state, connection: action.state };
  }
}
