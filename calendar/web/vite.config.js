import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

// Dev: Vite on 5177 proxies to the Mirai Calendar server (4500). Set PUBLIC_URL=http://localhost:5177 in calendar/server/.env while developing.
const target = process.env.API || 'http://localhost:4500';

export default defineConfig({
  plugins: [react(), tailwindcss()],
  build: { chunkSizeWarningLimit: 1200 },
  server: { port: 5177, host: true, proxy: { '/api': { target }, '/auth': { target } } },
});
