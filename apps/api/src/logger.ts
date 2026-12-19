import type { Logger } from './ports.ts';

/** JSON 1 行のログ（CloudWatch・Render 共通）。利用者の内容（本文・検索語など）は渡さない */
export const jsonLogger: Logger = {
  error(event, detail) {
    console.error(JSON.stringify({ level: 'error', event, ...detail }));
  },
};
