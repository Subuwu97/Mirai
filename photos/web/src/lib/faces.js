// Face grouping runs in the browser (Human + WebGL), so the server needs no machine-learning setup.
// While Photos is open it fetches photos that haven't been scanned, finds faces, and sends each face's
// box and 1024-number descriptor to the server, which groups them into people.
import { api } from './api.js';

const CONFIG = {
  modelBasePath: '/human-models/',
  backend: 'webgl',
  warmup: 'none',
  cacheSensitivity: 0,
  debug: false,
  filter: { enabled: false },
  face: {
    enabled: true,
    detector: { rotation: true, maxDetected: 20, minConfidence: 0.6, return: false },
    mesh: { enabled: true },
    iris: { enabled: false },
    description: { enabled: true },
    emotion: { enabled: false },
    antispoof: { enabled: false },
    liveness: { enabled: false },
    attention: { enabled: false },
  },
  body: { enabled: false },
  hand: { enabled: false },
  object: { enabled: false },
  gesture: { enabled: false },
  segmentation: { enabled: false },
};

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function loadImage(url) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('image failed to load'));
    img.src = url;
  });
}

/** Starts the background scanner. Returns a function that stops it. */
export function startFaceIndexer({ onProgress, onFound } = {}) {
  let stopped = false;
  (async () => {
    await sleep(4000); // let the timeline load first
    let human;
    try {
      const { default: Human } = await import('@vladmandic/human');
      human = new Human(CONFIG);
      await human.load();
    } catch (e) {
      console.info('[photos] face grouping unavailable in this browser:', e?.message || e);
      onProgress?.({ running: false, left: 0, unavailable: true });
      return;
    }
    while (!stopped) {
      let batch = [];
      try { batch = await api.get('/faces/pending?limit=12'); } catch { await sleep(60e3); continue; }
      if (!batch.length) { onProgress?.({ running: false, left: 0 }); await sleep(60e3); continue; }
      const { pending = batch.length } = await api.get('/people').catch(() => ({}));
      onProgress?.({ running: true, left: pending });
      let found = 0;
      for (const item of batch) {
        if (stopped) return;
        let faces = [];
        try {
          const img = await loadImage(item.url);
          const res = await human.detect(img);
          faces = (res.face || []).filter((f) => f.embedding?.length).map((f) => ({
            box: f.boxRaw, score: f.faceScore ?? f.score, embedding: Array.from(f.embedding),
          }));
        } catch { /* unreadable image: marked done with no faces */ }
        await api.post('/faces', { id: item.id, faces }).catch(() => {});
        found += faces.length;
        // Stay gentle on battery and the tab's responsiveness.
        await sleep(document.hidden ? 1500 : 250);
      }
      if (found) onFound?.();
    }
  })();
  return () => { stopped = true; };
}
