import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

// In dev, the Vite server (5173) proxies API, auth and media to the Tsunami server (4100).
// Set PUBLIC_URL=http://localhost:5173 in tsunami/server/.env while developing so sign-in returns here.
const target = process.env.TSUNAMI_API || 'http://localhost:4100';

export default defineConfig({
  plugins: [react(), tailwindcss()],
  // shared/web (the notification bell) lives outside this folder: resolve React from here, and let dev serve it.
  resolve: { dedupe: ['react', 'react-dom'] },
  build: { chunkSizeWarningLimit: 1200 },
  server: {
    fs: { allow: ['../..'] },
    port: 5173,
    host: true,
    proxy: {
      '/api': { target, changeOrigin: false },
      '/auth': { target, changeOrigin: false },
      '/media': { target, changeOrigin: false },
    },
  },
});
