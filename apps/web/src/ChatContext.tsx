import type { CreateChannelInput, Message, RealtimeEvent, User } from '@chat/shared';
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useReducer,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import type { Api } from './api.ts';
import { connectRealtime } from './realtime.ts';
import { initialState, reducer, type ChatState, type View } from './store.ts';

const LAST_CHANNEL_KEY = 'chat.lastChannel';

interface ChatActions {
  api: Api;
  setView(view: View): void;
  openThread(channelId: string, parentId: string): void;
  closeThread(): void;
  loadOlder(channelId: string): Promise<void>;
  send(channelId: string, text: string, parentId?: string | null): Promise<boolean>;
  edit(message: Message, text: string): Promise<boolean>;
  remove(message: Message): Promise<void>;
  react(message: Message, emoji: string): Promise<void>;
  createChannel(input: CreateChannelInput): Promise<boolean>;
  joinChannel(channelId: string): Promise<void>;
  leaveChannel(channelId: string): Promise<void>;
  refreshChannels(): Promise<void>;
  refreshUsers(): Promise<void>;
  showError(error: unknown): void;
  signOut(): void;
}

interface ChatContextValue extends ChatActions {
  state: ChatState;
  error: string | null;
  clearError(): void;
}

const ChatContext = createContext<ChatContextValue | null>(null);

export function useChat(): ChatContextValue {
  const value = useContext(ChatContext);
  if (!value) throw new Error('ChatProvider の外で useChat は使えません');
  return value;
}

function messageOf(error: unknown): string {
  if (typeof error === 'string') return error;
  return error instanceof Error ? error.message : 'エラーが起きました';
}

interface ProviderProps {
  me: User;
  api: Api;
  wsUrl: string;
  onSignOut: () => void;
  children: ReactNode;
}

export function ChatProvider({ me, api, wsUrl, onSignOut, children }: ProviderProps) {
  const [state, dispatch] = useReducer(reducer, me, initialState);
  const [error, setError] = useState<string | null>(null);

  // 出来事の処理は接続時に一度だけ登録するので、最新の状態は ref から読む
  const stateRef = useRef(state);
  stateRef.current = state;

  const showError = useCallback((e: unknown) => setError(messageOf(e)), []);

  const refreshChannels = useCallback(async () => {
    try {
      dispatch({ type: 'channels/loaded', channels: await api.channels() });
    } catch (e) {
      showError(e);
    }
  }, [api, showError]);

  const refreshUsers = useCallback(async () => {
    try {
      dispatch({ type: 'users/loaded', users: await api.users() });
    } catch (e) {
      showError(e);
    }
  }, [api, showError]);

  const loadLatest = useCallback(
    async (channelId: string) => {
      try {
        const page = await api.messages(channelId);
        dispatch({ type: 'messages/loaded', channelId, page, older: false });
        return page.messages[page.messages.length - 1]?.createdAt;
      } catch (e) {
        showError(e);
        return undefined;
      }
    },
    [api, showError],
  );

  /** 表示中のチャンネルを既読にする。時刻はサーバーが付けた最新メッセージの時刻を使う */
  const markActiveRead = useCallback(
    (latestAt?: string) => {
      const { view, messages } = stateRef.current;
      if (view?.kind !== 'channel' || document.visibilityState !== 'visible') return;
      const items = messages[view.channelId]?.items ?? [];
      const at = latestAt ?? items[items.length - 1]?.createdAt ?? new Date().toISOString();
      dispatch({ type: 'channel/read', channelId: view.channelId });
      api.markRead(view.channelId, at).catch(() => undefined);
    },
    [api],
  );

  // 最初の読み込み：利用者・チャンネル一覧と、前回開いていたチャンネル
  useEffect(() => {
    let cancelled = false;
    void (async () => {
      await refreshUsers();
      try {
        const channels = await api.channels();
        if (cancelled) return;
        dispatch({ type: 'channels/loaded', channels });
        // 読み込みの間に利用者が別の画面を開いていたら、そのままにする
        if (stateRef.current.view) return;
        const last = localStorage.getItem(LAST_CHANNEL_KEY);
        const target =
          channels.find((c) => c.id === last && c.isMember) ??
          channels.find((c) => c.name === 'general') ??
          channels.find((c) => c.isMember);
        if (target) dispatch({ type: 'view/set', view: { kind: 'channel', channelId: target.id } });
      } catch (e) {
        if (!cancelled) showError(e);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [api, refreshUsers, showError]);

  // チャンネルを開いたら、メッセージを読み込んで既読にする
  const activeChannelId = state.view?.kind === 'channel' ? state.view.channelId : null;
  useEffect(() => {
    if (!activeChannelId) return;
    localStorage.setItem(LAST_CHANNEL_KEY, activeChannelId);
    void loadLatest(activeChannelId).then(markActiveRead);
  }, [activeChannelId, loadLatest, markActiveRead]);

  // 別のタブから戻ってきたら、表示中のチャンネルを既読にする
  useEffect(() => {
    const onVisible = () => markActiveRead();
    document.addEventListener('visibilitychange', onVisible);
    return () => document.removeEventListener('visibilitychange', onVisible);
  }, [markActiveRead]);

  // リアルタイムの出来事
  useEffect(() => {
    const handle = (event: RealtimeEvent) => {
      const { view, thread } = stateRef.current;
      switch (event.type) {
        case 'message.created': {
          const { message } = event;
          dispatch({ type: 'message/upsert', message });
          if (message.parentId !== null || message.authorId === me.id) return;
          const isActive = view?.kind === 'channel' && view.channelId === message.channelId;
          if (isActive && document.visibilityState === 'visible') {
            dispatch({ type: 'channel/read', channelId: message.channelId });
            api.markRead(message.channelId, message.createdAt).catch(() => undefined);
          } else {
            dispatch({
              type: 'channel/unread',
              channelId: message.channelId,
              mention: message.mentions.includes(me.id),
            });
          }
          return;
        }
        case 'message.updated':
          dispatch({ type: 'message/upsert', message: event.message });
          return;
        case 'message.deleted':
          dispatch({ type: 'message/remove', message: event.message });
          return;
        case 'channel.created':
          void refreshChannels();
          return;
        case 'channel.member_added':
          // 参加者の一覧（メンションの候補）を読み直すため、チャンネル一覧も読み直す
          void refreshChannels();
          void refreshUsers();
          return;
        case 'channel.member_removed':
          void refreshChannels();
          if (event.userId !== me.id) return;
          {
            const name = stateRef.current.channels.find((c) => c.id === event.channelId)?.name;
            if (name) showError(`#${name} から外れました`);
          }
          // 自分が外れたチャンネルを見ていたら閉じる
          if (thread?.channelId === event.channelId) dispatch({ type: 'thread/close' });
          if (view?.kind === 'channel' && view.channelId === event.channelId) {
            const general = stateRef.current.channels.find((c) => c.name === 'general');
            if (general)
              dispatch({ type: 'view/set', view: { kind: 'channel', channelId: general.id } });
          }
          return;
      }
    };

    return connectRealtime({
      url: wsUrl,
      getTicket: async () => (await api.realtimeTicket()).ticket,
      onEvent: handle,
      onState: (s) => dispatch({ type: 'connection', state: s }),
      onReconnect: () => {
        // 切れている間に届かなかった出来事を、読み直して取り戻す
        void refreshChannels();
        const { view, thread } = stateRef.current;
        if (view?.kind === 'channel') void loadLatest(view.channelId);
        if (thread) {
          api
            .replies(thread.channelId, thread.parentId)
            .then(({ parent, replies }) => dispatch({ type: 'thread/loaded', parent, replies }))
            .catch(() => dispatch({ type: 'thread/close' }));
        }
      },
    });
  }, [api, loadLatest, me.id, refreshChannels, refreshUsers, showError, wsUrl]);

  const actions = useMemo<ChatActions>(
    () => ({
      api,
      showError,
      refreshChannels,
      refreshUsers,
      signOut: onSignOut,

      setView(view) {
        dispatch({ type: 'view/set', view });
        if (view.kind !== 'channel') dispatch({ type: 'thread/close' });
        else if (stateRef.current.thread?.channelId !== view.channelId) {
          dispatch({ type: 'thread/close' });
        }
      },

      openThread(channelId, parentId) {
        dispatch({ type: 'thread/open', channelId, parentId });
        api
          .replies(channelId, parentId)
          .then(({ parent, replies }) => dispatch({ type: 'thread/loaded', parent, replies }))
          .catch((e) => {
            dispatch({ type: 'thread/close' });
            showError(e);
          });
      },

      closeThread() {
        dispatch({ type: 'thread/close' });
      },

      async loadOlder(channelId) {
        const cursor = stateRef.current.messages[channelId]?.nextCursor;
        if (!cursor) return;
        try {
          const page = await api.messages(channelId, cursor);
          dispatch({ type: 'messages/loaded', channelId, page, older: true });
        } catch (e) {
          showError(e);
        }
      },

      async send(channelId, text, parentId = null) {
        try {
          const message = await api.postMessage(channelId, text, parentId);
          // リアルタイムでも届くが、自分の画面にはすぐ出す
          dispatch({ type: 'message/upsert', message });
          return true;
        } catch (e) {
          showError(e);
          return false;
        }
      },

      async edit(message, text) {
        try {
          dispatch({
            type: 'message/upsert',
            message: await api.editMessage(message.channelId, message.id, text),
          });
          return true;
        } catch (e) {
          showError(e);
          return false;
        }
      },

      async remove(message) {
        try {
          await api.deleteMessage(message.channelId, message.id);
        } catch (e) {
          showError(e);
        }
      },

      async react(message, emoji) {
        try {
          dispatch({
            type: 'message/upsert',
            message: await api.toggleReaction(message.channelId, message.id, emoji),
          });
        } catch (e) {
          showError(e);
        }
      },

      async createChannel(input) {
        try {
          const channel = await api.createChannel(input);
          await refreshChannels();
          dispatch({ type: 'view/set', view: { kind: 'channel', channelId: channel.id } });
          return true;
        } catch (e) {
          showError(e);
          return false;
        }
      },

      async joinChannel(channelId) {
        try {
          await api.joinChannel(channelId);
          await refreshChannels();
          dispatch({ type: 'view/set', view: { kind: 'channel', channelId } });
        } catch (e) {
          showError(e);
        }
      },

      async leaveChannel(channelId) {
        try {
          await api.leaveChannel(channelId);
          dispatch({ type: 'thread/close' });
          await refreshChannels();
          const general = stateRef.current.channels.find((c) => c.name === 'general');
          if (general)
            dispatch({ type: 'view/set', view: { kind: 'channel', channelId: general.id } });
        } catch (e) {
          showError(e);
        }
      },
    }),
    [api, onSignOut, refreshChannels, refreshUsers, showError],
  );

  const value = useMemo<ChatContextValue>(
    () => ({ ...actions, state, error, clearError: () => setError(null) }),
    [actions, state, error],
  );

  return <ChatContext.Provider value={value}>{children}</ChatContext.Provider>;
}
