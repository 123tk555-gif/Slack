// Render で動かすサーバーを、1 つのファイル（dist/render.mjs）にまとめる。
//   npm run build:render -w @chat/api
// Render には AWS SDK が入っていないので、Lambda 用と違って SDK もまとめに含める
import { build } from 'esbuild';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const apiDir = join(dirname(fileURLToPath(import.meta.url)), '..');

await build({
  entryPoints: [join(apiDir, 'src', 'render', 'main.ts')],
  outfile: join(apiDir, 'dist', 'render.mjs'),
  bundle: true,
  platform: 'node',
  target: 'node24',
  format: 'esm',
  sourcemap: true,
  // pg の高速版（C 言語の部品）は使わない
  external: ['pg-native'],
  logLevel: 'warning',
  // まとめた ESM の中で、CommonJS の部品が require を使えるようにする
  banner: {
    js: 'import { createRequire } from "node:module"; const require = createRequire(import.meta.url);',
  },
});
console.log('dist/render.mjs を作りました');
