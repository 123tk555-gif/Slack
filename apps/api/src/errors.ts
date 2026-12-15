export type ErrorCode =
  'bad_request' | 'unauthorized' | 'forbidden' | 'not_found' | 'conflict' | 'internal';

const STATUS: Record<ErrorCode, number> = {
  bad_request: 400,
  unauthorized: 401,
  forbidden: 403,
  not_found: 404,
  conflict: 409,
  internal: 500,
};

/** 利用者に見せてよいエラー。message は画面にそのまま出す */
export class AppError extends Error {
  readonly status: number;

  constructor(
    readonly code: ErrorCode,
    message: string,
  ) {
    super(message);
    this.name = 'AppError';
    this.status = STATUS[code];
  }
}

export const badRequest = (message: string) => new AppError('bad_request', message);
export const forbidden = (message = 'この操作をする権限がありません') =>
  new AppError('forbidden', message);
export const notFound = (message = '見つかりません') => new AppError('not_found', message);
export const conflict = (message: string) => new AppError('conflict', message);
