import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

const API = 'http://127.0.0.1:3000';

export default defineConfig({
  plugins: [react()],
  server: {
    port: 5173,
    strictPort: true,
    // ローカル開発では、API・設定・WebSocket をローカル開発用サーバーへ中継する
    proxy: {
      '/api': API,
      '/config.json': API,
      '/ws': { target: API.replace('http', 'ws'), ws: true },
    },
  },
});
