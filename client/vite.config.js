import { defineConfig } from 'vite';

/* the page and the API share one origin in dev: /api goes to the Express server, so the session cookie just works */
export default defineConfig({
  server: { port: 5173, proxy: { '/api': 'http://localhost:3000' } },
  build: { target: 'es2020' },
  /* The Face ID worker is built as a classic script (iife) so it can importScripts() opencv.js, and gets a fixed name prefix:
     the server sends the file named assets/face-worker-<hash>.js with its own CSP (server/src/app.js, WORKER_FILE). */
  worker: { format: 'iife', rollupOptions: { output: { entryFileNames: 'assets/face-worker-[hash].js' } } }
});
