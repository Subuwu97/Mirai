import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

// Dev: Vite on 5175 proxies to the Cloud server (4300). Set PUBLIC_URL=http://localhost:5175 in cloud/server/.env while developing.
const target = process.env.CLOUD_API || 'http://localhost:4300';

export default defineConfig({
  plugins: [react(), tailwindcss()],
  // shared/web (the notification bell) lives outside this folder: resolve React from here, and let dev serve it.
  resolve: { dedupe: ['react', 'react-dom'] },
  build: { chunkSizeWarningLimit: 1200 },
  server: {
    fs: { allow: ['../..'] }, port: 5175, host: true, proxy: { '/api': { target }, '/auth': { target }, '/dav': { target } } },
});
