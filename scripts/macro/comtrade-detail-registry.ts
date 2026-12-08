import { createHash } from 'node:crypto';

/**
 * Cómo se le pregunta al registro de Naciones Unidas por un desglose: las
 * peticiones, sus reintentos y el tope de filas del nivel gratuito. El porqué de
 * cada filtro está en `collect-comtrade-trade-detail.ts`.
 */

const BASE = 'https://comtradeapi.un.org/public/v1/preview/C/A/HS';
const REFERENCE_BASE = 'https://comtradeapi.un.org/files/v1/app/reference';
/** Código de Bolivia como reportero en el registro. */
const REPORTER = 68;
const UA = 'Mozilla/5.0 (compatible; ObservatorioEconomicoBO/1.0)';
/** El endpoint «preview» tiene límite de frecuencia; mismo margen que el colector hermano. */
export const PAUSE_MS = 1_500;
const ATTEMPTS = 4;

export interface Row {
  readonly motCode: number;
  readonly customsCode: string;
  readonly partner2Code: number;
  readonly partnerCode: number;
  readonly cmdCode: string;
  readonly primaryValue: number | null;
}

export type FlowCode = 'X' | 'M';

export interface Flow {
  readonly code: FlowCode;
  readonly verb: string;
}

export function sleep(milliseconds: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}

async function fetchWithRetry(url: string, label: string): Promise<{ bytes: Buffer; url: string }> {
  let failure = 'sin intentos';
  for (let attempt = 1; attempt <= ATTEMPTS; attempt += 1) {
    try {
      const response = await fetch(url, {
        headers: { 'User-Agent': UA },
        signal: AbortSignal.timeout(45_000),
      });
      if (response.ok) return { bytes: Buffer.from(await response.arrayBuffer()), url };
      failure = `respondio ${response.status}`;
    } catch (error: unknown) {
      failure = error instanceof Error ? error.message : 'fallo de red';
    }
    await sleep(PAUSE_MS * attempt * 2);
  }
  throw new Error(`${label}: el registro ${failure} tras ${ATTEMPTS} intentos`);
}

/**
 * Las filas que valen el total: sin desglose por modo de transporte, por
 * procedimiento aduanero ni por segundo socio. Mismo filtro que el colector
 * del total nacional, aplicado ahora a cada socio o a cada capítulo por
 * separado en vez de al mundo entero.
 */
export function isAggregateRow(row: Row): boolean {
  return row.motCode === 0 && row.customsCode === 'C00' && row.partner2Code === 0;
}

/** Nombres de los 310 socios del registro, en inglés, tal como el registro los declara. */
export async function fetchPartnerNames(): Promise<ReadonlyMap<number, string>> {
  const { bytes } = await fetchWithRetry(`${REFERENCE_BASE}/partnerAreas.json`, 'lista de socios');
  const parsed = JSON.parse(bytes.toString('utf-8')) as {
    results: ReadonlyArray<{ PartnerCode: string; PartnerDesc: string }>;
  };
  const names = new Map<number, string>();
  for (const entry of parsed.results) {
    const code = Number(entry.PartnerCode);
    if (Number.isFinite(code)) names.set(code, entry.PartnerDesc);
  }
  return names;
}

/** Nombres de los 97 capítulos de dos dígitos del Sistema Armonizado (edición HS6/2022). */
export async function fetchChapterNames(): Promise<ReadonlyMap<string, string>> {
  const { bytes } = await fetchWithRetry(`${REFERENCE_BASE}/H6.json`, 'lista de capitulos');
  const parsed = JSON.parse(bytes.toString('utf-8')) as {
    results: ReadonlyArray<{ id: string; text: string }>;
  };
  const names = new Map<string, string>();
  for (const entry of parsed.results) {
    if (/^\d{2}$/u.test(entry.id)) names.set(entry.id, entry.text);
  }
  return names;
}

export interface YearFetch {
  readonly year: number;
  readonly rows: readonly Row[];
  readonly bytes: Buffer;
  readonly url: string;
  readonly sha256: string;
  readonly retrievedAt: string;
}

export async function fetchYear(
  flow: Flow,
  year: number,
  query: string,
  label: string,
): Promise<YearFetch> {
  const url = `${BASE}?reporterCode=${REPORTER}&period=${year}&flowCode=${flow.code}${query}`;
  const { bytes } = await fetchWithRetry(url, `${label} ${flow.code} ${year}`);
  const parsed = JSON.parse(bytes.toString('utf-8')) as { data?: readonly Row[]; count?: number };
  const rows = parsed.data ?? [];
  // El nivel «preview» corta la respuesta en 500 filas y lo dice en `count`
  // sin devolver el resto: 2024 y 2025 ya rozan ese techo con el filtro de
  // abajo puesto, y sin él lo superan y faltan socios grandes sin que la
  // respuesta lo señale de otro modo. Cortar la corrida es preferible a
  // escribir una siembra que calla un socio como si hubiera dejado de
  // comerciar.
  if (parsed.count === 500 || rows.length >= 500) {
    throw new Error(
      `${label} ${flow.code} ${year}: la respuesta llego al tope de 500 filas del nivel gratuito; ` +
        'el desglose de este año se truncó y no se puede confiar en él sin estrechar más el filtro.',
    );
  }
  const retrievedAt = `${new Date().toISOString().slice(0, 19)}Z`;
  return {
    year,
    rows,
    bytes,
    url,
    sha256: createHash('sha256').update(bytes).digest('hex'),
    retrievedAt,
  };
}
