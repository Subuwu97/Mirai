import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

// Dev: Vite on 5178 proxies to the Mirai Contacts server (4600). Set CONTACTS_URL=http://localhost:5178 in calendar/server/.env while developing.
const target = process.env.API || 'http://localhost:4600';

export default defineConfig({
  plugins: [react(), tailwindcss()],
  // shared/web (the notification bell) lives outside this folder: resolve React from here, and let dev serve it.
  resolve: { dedupe: ['react', 'react-dom'] },
  build: { chunkSizeWarningLimit: 1200 },
  server: { fs: { allow: ['../..'] }, port: 5178, host: true, proxy: { '/api': { target }, '/auth': { target } } },
});
