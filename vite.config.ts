import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig, loadEnv } from 'vite';

// The client builds into dist/client, which the compiled server (dist/app.js) serves.
export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), '');
  const target = `http://localhost:${env.PORT ?? 3001}`;
  // In development the proxy signs in with SENDER_PASSWORD from .env, so hot reloads never stop at a password prompt.
  const headers = env.SENDER_PASSWORD
    ? { authorization: `Basic ${Buffer.from(`dev:${env.SENDER_PASSWORD}`).toString('base64')}` }
    : undefined;
  return {
    root: 'client',
    plugins: [react(), tailwindcss()],
    build: { outDir: '../dist/client', emptyOutDir: true },
    server: {
      port: Number(env.VITE_PORT ?? 5173),
      host: env.VITE_HOST ?? 'localhost',
      proxy: { '/api': { target, headers }, '/readings': { target, headers } },
    },
  };
});
