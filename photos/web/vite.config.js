import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import fs from 'node:fs';
import path from 'node:path';

// Dev: Vite on 5176 proxies to the Photos side of the Cloud server (4400). Set PHOTOS_URL=http://localhost:5176 in cloud/server/.env while developing.
const target = process.env.PHOTOS_API || 'http://localhost:4400';

// Face grouping runs in the browser with Human; its models are served from /human-models/.
const MODELS = ['blazeface', 'facemesh', 'faceres'];
const modelDir = path.resolve('node_modules/@vladmandic/human/models');
const faceModels = () => ({
  name: 'face-models',
  configureServer(server) {
    server.middlewares.use('/human-models', (req, res, next) => {
      const f = path.join(modelDir, path.basename(req.url.split('?')[0]));
      if (!MODELS.some((m) => path.basename(f).startsWith(m)) || !fs.existsSync(f)) return next();
      res.setHeader('Content-Type', f.endsWith('.json') ? 'application/json' : 'application/octet-stream');
      fs.createReadStream(f).pipe(res);
    });
  },
  writeBundle(opts) {
    const out = path.join(opts.dir, 'human-models');
    fs.mkdirSync(out, { recursive: true });
    for (const m of MODELS) for (const ext of ['json', 'bin']) fs.copyFileSync(path.join(modelDir, `${m}.${ext}`), path.join(out, `${m}.${ext}`));
  },
});

export default defineConfig({
  plugins: [react(), tailwindcss(), faceModels()],
  // shared/web (the notification bell) lives outside this folder: resolve React from here, and let dev serve it.
  resolve: { dedupe: ['react', 'react-dom'] },
  build: { chunkSizeWarningLimit: 2500 },
  server: { fs: { allow: ['../..'] }, port: 5176, host: true, proxy: { '/api': { target }, '/auth': { target } } },
});
