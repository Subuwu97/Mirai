// Offline reverse geocoding for Mirai Photos: GPS → nearest city, region and country,
// using the GeoNames cities list (cities.json). Nothing is sent to any outside service.
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
let index = null;
const countryNames = new Intl.DisplayNames(['en'], { type: 'region' });

function load() {
  if (index) return index;
  const cities = require('cities.json');
  const admin1 = new Map(require('cities.json/admin1.json').map((a) => [a.code, a.name]));
  const n = cities.length;
  const lat = new Float32Array(n);
  const lon = new Float32Array(n);
  const grid = new Map(); // "latCell:lonCell" -> [indices], 1° cells
  for (let i = 0; i < n; i++) {
    lat[i] = Number(cities[i].lat);
    lon[i] = Number(cities[i].lng);
    const k = `${Math.floor(lat[i])}:${Math.floor(lon[i])}`;
    if (!grid.has(k)) grid.set(k, []);
    grid.get(k).push(i);
  }
  index = { cities, admin1, lat, lon, grid };
  return index;
}

/** { city, region, country } or null when nothing is within ~150 km. */
export function reverseGeocode(la, lo) {
  if (!Number.isFinite(la) || !Number.isFinite(lo) || (la === 0 && lo === 0)) return null;
  const { cities, admin1, lat, lon, grid } = load();
  const cosLat = Math.cos((la * Math.PI) / 180);
  let best = -1;
  let bestD = Infinity;
  for (let r = 0; r <= 2 && best < 0; r++) {
    for (let dy = -r; dy <= r; dy++) {
      for (let dx = -r; dx <= r; dx++) {
        if (Math.max(Math.abs(dx), Math.abs(dy)) !== r) continue;
        let gx = Math.floor(lo) + dx;
        if (gx < -180) gx += 360; else if (gx >= 180) gx -= 360;
        for (const i of grid.get(`${Math.floor(la) + dy}:${gx}`) || []) {
          let dLon = lon[i] - lo;
          if (dLon > 180) dLon -= 360; else if (dLon < -180) dLon += 360;
          const d = (lat[i] - la) ** 2 + (dLon * cosLat) ** 2;
          if (d < bestD) { bestD = d; best = i; }
        }
      }
    }
  }
  if (best < 0 || Math.sqrt(bestD) > 1.5) return null;
  const c = cities[best];
  let country = c.country;
  try { country = countryNames.of(c.country) || c.country; } catch { /* unknown code */ }
  // GeoNames lists city districts ("Paris 04 Hôtel-de-Ville", "Lyon 03"); show the city.
  const city = c.name.replace(/^(.+?)\s+\d{1,2}(\s.*)?$/, '$1');
  return { city, region: admin1.get(`${c.country}.${c.admin1}`) || null, country };
}
