/** Como se leen los campos sueltos de la entrega de establecimientos del 2026-09-21. */

/** Las etiquetas de OpenStreetMap que son un contacto, por lo que son. */
export const PHONE_TAGS = ['phone', 'contact:phone', 'mobile', 'contact:mobile'];
export const EMAIL_TAGS = ['email', 'contact:email'];
export const WEBSITE_TAGS = ['website', 'contact:website', 'url'];
export const SOCIAL_TAGS = [
  'contact:facebook',
  'contact:instagram',
  'contact:twitter',
  'contact:tiktok',
  'contact:youtube',
  'contact:whatsapp',
  'facebook',
  'instagram',
];

/**
 * Los valores de una etiqueta de OpenStreetMap, que puede traer varios.
 *
 * El punto y coma es como OpenStreetMap separa dos telefonos en un campo. Se
 * parten por el separador que el publicador usa y por ningun otro: partir por
 * la barra o por la coma decidiria donde acaba un numero, que es una
 * suposicion sobre el dato.
 */
export function taggedValues(tags, keys, shortest, longest) {
  const values = [];
  for (const key of keys) {
    const tagged = tags[key];
    if (typeof tagged !== 'string') continue;
    for (const piece of tagged.split(';')) {
      const value = piece.trim();
      if (value.length >= shortest && value.length <= longest && !values.includes(value)) {
        values.push(value);
      }
    }
  }
  return values;
}

export function metresBetween(oneLat, oneLon, otherLat, otherLon) {
  const north = (otherLat - oneLat) * 111320;
  const east = (otherLon - oneLon) * 111320 * Math.cos((oneLat * Math.PI) / 180);
  return Math.hypot(north, east);
}

/** La mediana, que un punto a 500 km no arrastra como si fuera la media. */
function median(values) {
  const sorted = [...values].sort((one, other) => one - other);
  return sorted[Math.floor(sorted.length / 2)];
}

/**
 * El centro de cada municipio, sacado de los propios registros que lo nombran.
 *
 * Mismo procedimiento que en la entrega del registro mercantil: no hay
 * poligonos municipales aqui, y donde cae la mayoria de los que dicen estar en
 * un municipio sirve para lo unico que se le pide, ver quien esta lejisimos.
 */
export function municipalCentres(records, municipalityOf) {
  const grouped = new Map();
  for (const record of records) {
    const name = municipalityOf(record);
    if (!name) continue;
    const cell = grouped.get(name);
    if (cell) cell.push(record);
    else grouped.set(name, [record]);
  }
  const centres = new Map();
  for (const [name, rows] of grouped) {
    centres.set(name, {
      latitude: median(rows.map((row) => row.latitud)),
      longitude: median(rows.map((row) => row.longitud)),
    });
  }
  return centres;
}

/** Un texto que el publicador escribio, o null si lo dejo en blanco. */
export function stated(value, longest) {
  const text = typeof value === 'string' ? value.trim() : '';
  if (text.length === 0) return null;
  return text.slice(0, longest);
}

/**
 * Las etiquetas del publicador, con los valores que no son texto escritos.
 *
 * El directorio de una entidad publica numeros —la latitud, un contador de
 * distancia— dentro del mismo objeto que sus textos. Se guardan escritos tal
 * como vienen, porque el campo donde viven es de texto y porque quitarlos
 * seria decidir que parte de lo que publico la entidad no cuenta.
 */
export function writtenTags(tags) {
  const written = {};
  for (const [key, value] of Object.entries(tags ?? {})) {
    if (value === null || value === undefined) continue;
    if (typeof value === 'object') continue;
    const text = String(value).trim();
    if (text.length > 0) written[key] = text;
  }
  return Object.keys(written).length > 0 ? written : null;
}

/**
 * El municipio de una fila, con su departamento delante.
 *
 * Con el nombre solo no vale: hay un San Ignacio en Beni y otro en Santa Cruz,
 * a 400 km. Juntarlos pondria el centro del municipio en medio de los dos y el
 * cotejo diria que las farmacias de ambos estan lejos de su propio pueblo.
 */
export function municipalityKeyOf(record) {
  const municipality = stated(record.municipio, 160);
  return municipality ? `${stated(record.departamento, 80)}|${municipality}` : null;
}
