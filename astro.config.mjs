import { defineConfig } from 'astro/config';
import sitemap from '@astrojs/sitemap';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { viteStaticCopy } from 'vite-plugin-static-copy';

const pyodideDir = dirname(fileURLToPath(import.meta.resolve('pyodide')));
const pyodideFiles = [
  'pyodide.mjs',
  'pyodide.asm.mjs',
  'pyodide.asm.wasm',
  'pyodide-lock.json',
  'python_stdlib.zip',
];

// 上线部署后，把下面的网址换成你的正式网址（例如 https://你的名字.pages.dev）
export default defineConfig({
  site: 'https://my-site-hct.pages.dev',
  integrations: [sitemap()],
  vite: {
    plugins: [viteStaticCopy({
      targets: pyodideFiles.map(file => ({
        src: join(pyodideDir, file).replace(/\\/g, '/'),
        dest: 'pyodide',
      })),
    })],
  },
});
