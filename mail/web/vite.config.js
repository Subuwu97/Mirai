import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

// Dev: Vite on 5174 proxies to the mail server (4200). Set PUBLIC_URL=http://localhost:5174 in mail/server/.env while developing.
const target = process.env.MAIL_API || 'http://localhost:4200';

export default defineConfig({
  plugins: [react(), tailwindcss()],
  // shared/web (the notification bell) lives outside this folder: resolve React from here, and let dev serve it.
  resolve: { dedupe: ['react', 'react-dom'] },
  build: { chunkSizeWarningLimit: 1200 },
  server: {
    fs: { allow: ['../..'] }, port: 5174, host: true, proxy: { '/api': { target }, '/auth': { target } } },
});
