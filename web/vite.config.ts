import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';
import { htmlContentPlugin } from './plugins/html-content';

const ROOT_DIR = dirname(fileURLToPath(import.meta.url));

export default defineConfig({
  base: process.env.BASE_PATH ?? '/',
  plugins: [htmlContentPlugin()],
  build: {
    rollupOptions: {
      input: {
        index: resolve(ROOT_DIR, 'index.html'),
        v1: resolve(ROOT_DIR, 'v1/index.html'),
        v2: resolve(ROOT_DIR, 'v2/index.html'),
        v3: resolve(ROOT_DIR, 'v3/index.html'),
        review: resolve(ROOT_DIR, 'review/index.html'),
      },
    },
  },
});
