#!/usr/bin/env node
// Regenerates the installable-app icons in brand/png/ from brand/svg/icon-*.svg (run after changing the icons,
// then npm run setup copies them into each app). Needs Playwright's Chromium:  npx playwright install chromium
//   node scripts/make-app-icons.mjs            (all apps)
//   node scripts/make-app-icons.mjs soralab    (just these)
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const B = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'brand');
let chromium;
try { ({ chromium } = await import('playwright')); } catch {
  console.error('Playwright is needed: npm i -D playwright && npx playwright install chromium'); process.exit(1);
}
const apps = { tsunami: 'icon-video', mail: 'icon-mail', cloud: 'icon-cloud', photos: 'icon-photos', calendar: 'icon-calendar', contacts: 'icon-contacts', hikari: 'icon-chat', soralab: 'icon-creative', account: 'icon-account' };
// Tile backgrounds that differ from the suite's default.
const tiles = {
  hikari: 'radial-gradient(circle at 50% 45%,#1b2350 0%,#0A0F24 70%)',
  soralab: 'radial-gradient(circle at 50% 35%,#1d2252 0%,#0a0d24 70%)',
};
const only = process.argv.slice(2);
fs.mkdirSync(path.join(B, 'png'), { recursive: true });
const browser = await chromium.launch();
const page = await browser.newPage();
// [file suffix, size, icon share of the tile, corner radius]: "any" is a rounded tile; maskable fills the square
// and keeps the icon inside the safe zone; 180 is the iOS home-screen icon (iOS rounds it itself).
for (const [app, icon] of Object.entries(apps).filter(([a]) => !only.length || only.includes(a))) {
  // An app with full artwork (brand/raster/<app>-logo.webp, e.g. Tsunami) uses it edge to edge; its own background
  // is the tile. Maskable icons keep it inside the safe zone.
  const art = path.join(B, 'raster', `${app}-logo.webp`);
  if (fs.existsSync(art)) {
    const src = `data:image/webp;base64,${fs.readFileSync(art).toString('base64')}`;
    for (const [suffix, size, inner] of [['192', 192, 1], ['512', 512, 1], ['maskable-512', 512, 0.82], ['180', 180, 1]]) {
      await page.setViewportSize({ width: size, height: size });
      await page.setContent(`<body style="margin:0;background:#000;display:grid;place-items:center;width:${size}px;height:${size}px"><img src="${src}" style="width:${inner * size}px;height:${inner * size}px"></body>`);
      await page.waitForFunction(() => document.images[0].complete);
      await page.screenshot({ path: path.join(B, 'png', `${app}-${suffix}.png`) });
    }
    continue;
  }
  const uri = `data:image/svg+xml;base64,${fs.readFileSync(path.join(B, 'svg', `${icon}.svg`)).toString('base64')}`;
  for (const [suffix, size, inner, radius] of [['192', 192, 0.72, 0.22], ['512', 512, 0.72, 0.22], ['maskable-512', 512, 0.58, 0], ['180', 180, 0.7, 0]]) {
    await page.setViewportSize({ width: size, height: size });
    await page.setContent(`<body style="margin:0;background:transparent"><div style="width:${size}px;height:${size}px;border-radius:${radius * size}px;
      background:${tiles[app] || 'radial-gradient(circle at 30% 20%,#2b3263 0%,#1A1F3D 70%)'};display:grid;place-items:center">
      <img src="${uri}" style="width:${inner * size}px;height:${inner * size}px"></div></body>`);
    await page.screenshot({ path: path.join(B, 'png', `${app}-${suffix}.png`), omitBackground: true });
  }
}
await browser.close();
console.log(`Wrote ${(only.length || Object.keys(apps).length) * 4} icons to brand/png/`);
