/**
 * Comparar un registro nuevo contra los lugares que el observatorio ya guarda,
 * cuando no hay identificador comun: por cercania y por nombre.
 */

import { readFile } from 'node:fs/promises';

const STOP = new Set(['de', 'la', 'el', 'los', 'las', 'del', 'y', 'en', 'sa', 'srl', 'ltda']);

/** Words worth comparing, with the accents and the filler taken out. */
function significantWords(name) {
  const plain = name
    .normalize('NFD')
    .replace(/[̀-ͯ]/gu, '')
    .toLowerCase()
    .replace(/[^a-z0-9 ]/gu, ' ');
  return new Set(plain.split(/\s+/u).filter((word) => word.length > 2 && !STOP.has(word)));
}

function metresBetween(oneLat, oneLon, otherLat, otherLon) {
  const north = (otherLat - oneLat) * 111320;
  const east = (otherLon - oneLon) * 111320 * Math.cos((oneLat * Math.PI) / 180);
  return Math.hypot(north, east);
}

/**
 * The places the observatory holds, indexed by a coarse grid.
 *
 * Half a thousandth of a degree is about 55 metres, so the nine cells around a
 * point contain everything within the distance this comparison cares about.
 * Without the grid the comparison is 5.721 × 26.671 distances.
 */
export function indexHeldPlaces(places) {
  const grid = new Map();
  for (const place of places) {
    const key = `${Math.round(place.latitude * 2000)}:${Math.round(place.longitude * 2000)}`;
    const cell = grid.get(key);
    if (cell) cell.push(place);
    else grid.set(key, [place]);
  }
  return grid;
}

/**
 * The held place this one probably is, or null.
 *
 * Two conditions, both needed: close enough that they cannot be two premises,
 * and named similarly enough that they are not two different shops in one
 * building. Half the significant words in common is the threshold, which is
 * what separates «Heladería Dumbo» from «Dumbo» at five metres — the same
 * business — from two unrelated tenants of the same gallery.
 *
 * It returns a suspicion and never merges. Merging would delete a real second
 * branch on the same block, which is the decision the three-city corpus already
 * took and there is no reason to take the opposite one here.
 */
export function resemblanceTo(grid, record, limitMetres = 40, sharedWords = 0.5) {
  const words = significantWords(record.nombre);
  if (words.size === 0) return null;
  let best = null;
  const cellLat = Math.round(record.latitud * 2000);
  const cellLon = Math.round(record.longitud * 2000);
  for (let downLat = -1; downLat <= 1; downLat += 1) {
    for (let acrossLon = -1; acrossLon <= 1; acrossLon += 1) {
      for (const held of grid.get(`${cellLat + downLat}:${cellLon + acrossLon}`) ?? []) {
        const metres = metresBetween(
          record.latitud,
          record.longitud,
          held.latitude,
          held.longitude,
        );
        if (metres > limitMetres) continue;
        let shared = 0;
        for (const word of words) if (held.words.has(word)) shared += 1;
        const overlap = shared / (words.size + held.words.size - shared);
        if (overlap >= sharedWords && (best === null || overlap > best.overlap)) {
          best = { overlap, placeId: held.placeId, name: held.name, metres };
        }
      }
    }
  }
  if (!best) return null;
  return { placeId: best.placeId, name: best.name, metres: Math.round(best.metres * 10) / 10 };
}

/** The held corpus, read from the seed on disk with the words precomputed. */
export async function readHeldPlacesForComparison(directory, readdir, join) {
  const files = (await readdir(directory)).filter((name) => name.endsWith('.json'));
  const places = [];
  for (const file of files) {
    const seed = JSON.parse(await readFile(join(directory, file), 'utf8'));
    for (const place of seed.places ?? []) {
      places.push({
        placeId: place.placeId,
        name: place.name,
        words: significantWords(place.name),
        latitude: place.latitude,
        longitude: place.longitude,
      });
    }
  }
  return places;
}
