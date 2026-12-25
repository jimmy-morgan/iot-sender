import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig, loadEnv } from 'vite';

// The client builds into dist/client, which the compiled server (dist/app.js) serves.
export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), '');
  const target = `http://localhost:${env.PORT ?? 3001}`;
  const host = env.VITE_HOST ?? 'localhost';
  // The proxy signs in with SENDER_PASSWORD so hot reloads never stop at a password prompt, but only where nobody else
  // can reach the dev server: on loopback, or behind a loopback-only port mapping the caller vouches for.
  const signIn = ['localhost', '127.0.0.1', '::1'].includes(host) || env.DEV_PROXY_SIGN_IN === 'true';
  const headers =
    signIn && env.SENDER_PASSWORD
      ? { authorization: `Basic ${Buffer.from(`dev:${env.SENDER_PASSWORD}`).toString('base64')}` }
      : undefined;
  return {
    root: 'client',
    plugins: [react(), tailwindcss()],
    build: { outDir: '../dist/client', emptyOutDir: true },
    server: {
      port: Number(env.VITE_PORT ?? 5173),
      host,
      proxy: { '/api': { target, headers }, '/readings': { target, headers } },
    },
  };
});
