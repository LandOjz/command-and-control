/**
 * Bake the preset areas' OSM geometry into public/terrain/<key>.json.
 *
 * The public Overpass mirrors queue, rate-limit and occasionally serve an error
 * page under a 200. That is survivable for an arbitrary coordinate the player
 * typed, but it must never stand between a new player and the first mission, so
 * the shipped areas carry their terrain with them.
 *
 * The baked bbox is deliberately larger than any AO drawn from it; the loader
 * clips to the area of operations anyway.
 *
 * Usage: node scripts/bake-terrain.mjs [key ...]
 */

import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const OUT_DIR = resolve(dirname(fileURLToPath(import.meta.url)), '..', 'public', 'terrain');

const PRESETS = JSON.parse(
  await readFile(resolve(dirname(fileURLToPath(import.meta.url)), '..', 'src', 'missions.json'), 'utf8'),
);

const ENDPOINTS = [
  'https://overpass-api.de/api/interpreter',
  'https://maps.mail.ru/osm/tools/overpass/api/interpreter',
  'https://overpass.kumi.systems/api/interpreter',
  'https://overpass.private.coffee/api/interpreter',
];

// ~280 m north-south; longitude is widened by latitude so the box stays square.
const PAD_LAT = 0.0025;

function query(lat, lon) {
  const padLon = PAD_LAT / Math.max(0.2, Math.cos((lat * Math.PI) / 180));
  const b = [lat - PAD_LAT, lon - padLon, lat + PAD_LAT, lon + padLon].join(',');
  return `[out:json][timeout:90];
(
  way["building"](${b});
  relation["building"](${b});
  way["building:part"](${b});
  way["man_made"~"^(storage_tank|silo|water_tower|tower|works)$"](${b});
  way["barrier"](${b});
  node["barrier"~"^(bollard|block|gate)$"](${b});
  way["natural"~"^(wood|scrub|water|wetland|tree_row|heath|hedge|scree|rock)$"](${b});
  relation["natural"~"^(wood|scrub|water|wetland)$"](${b});
  node["natural"="tree"](${b});
  way["landuse"](${b});
  relation["landuse"~"^(forest|industrial|residential)$"](${b});
  way["amenity"~"^(parking|fuel|shelter)$"](${b});
  way["leisure"~"^(garden|pitch|park|playground)$"](${b});
  way["highway"](${b});
  way["waterway"~"^(river|stream|canal|ditch)$"](${b});
  way["railway"~"^(rail|tram|disused)$"](${b});
);
out body geom;`;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function fetchOne(preset) {
  const data = query(preset.lat, preset.lon);
  for (let round = 0; round < 3; round++) {
    for (const endpoint of ENDPOINTS) {
      try {
        const res = await fetch(endpoint, { method: 'POST', body: new URLSearchParams({ data }) });
        const text = await res.text();
        if (!res.ok || !text.trimStart().startsWith('{')) {
          await sleep(1500);
          continue;
        }
        const json = JSON.parse(text);
        if (!Array.isArray(json.elements)) { await sleep(1500); continue; }
        // A regional mirror answers instantly and empty; treat that as a miss
        // unless every mirror agrees the area really is bare.
        if (json.elements.length === 0 && round < 2) { await sleep(1500); continue; }
        return { elements: json.elements, host: new URL(endpoint).host };
      } catch {
        await sleep(1500);
      }
    }
    await sleep(4000 * (round + 1));
  }
  return null;
}

const wanted = process.argv.slice(2);
const todo = wanted.length ? PRESETS.filter((p) => wanted.includes(p.key)) : PRESETS;

await mkdir(OUT_DIR, { recursive: true });

let ok = 0;
for (const preset of todo) {
  const got = await fetchOne(preset);
  if (!got) {
    console.log(`${preset.key.padEnd(22)} FAILED`);
    continue;
  }
  // Keep only the fields the loader reads; the raw payload is mostly metadata.
  const slim = got.elements
    .filter((e) => e.tags && (e.geometry || e.members || (e.lat !== undefined && e.lon !== undefined)))
    .map((e) => ({
      type: e.type,
      tags: e.tags,
      ...(e.lat !== undefined ? { lat: +e.lat.toFixed(7), lon: +e.lon.toFixed(7) } : {}),
      ...(e.geometry ? { geometry: e.geometry.map((g) => ({ lat: +g.lat.toFixed(7), lon: +g.lon.toFixed(7) })) } : {}),
      ...(e.members
        ? {
            members: e.members
              .filter((m) => m.geometry && (m.role === 'outer' || m.role === ''))
              .map((m) => ({ role: m.role, geometry: m.geometry.map((g) => ({ lat: +g.lat.toFixed(7), lon: +g.lon.toFixed(7) })) })),
          }
        : {}),
    }));

  const path = resolve(OUT_DIR, `${preset.key}.json`);
  await writeFile(path, JSON.stringify(slim));
  const kb = Math.round(JSON.stringify(slim).length / 1024);
  console.log(`${preset.key.padEnd(22)} ${String(slim.length).padStart(4)} features  ${String(kb).padStart(4)} KB  via ${got.host}`);
  ok++;
  await sleep(2500);
}
console.log(`\nbaked ${ok}/${todo.length}`);
