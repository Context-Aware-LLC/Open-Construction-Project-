import react from '@vitejs/plugin-react';
import { defineConfig } from 'vitest/config';

// Tests run as a browser far from the business would: nothing on the desk may
// read the browser's own time zone.
if (process.env.VITEST) process.env.TZ = 'Asia/Tokyo';

export default defineConfig({
  // Relative, so the build works under any folder.
  base: './',
  plugins: [
    react(),
    {
      // The page's content policy would block Vite's dev server; builds keep it.
      name: 'dev-without-csp',
      apply: 'serve',
      transformIndexHtml: (html) => html.replace(/<meta http-equiv="Content-Security-Policy"[^>]*>/, ''),
    },
  ],
  // Own-server config.json comes from `pnpm web`.
  server: { port: 5173, proxy: { '/config.json': 'http://127.0.0.1:3000' } },
  test: { environment: 'jsdom', include: ['test/**/*.test.{ts,tsx}'], setupFiles: ['test/setup.ts'] },
});
