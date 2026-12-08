/**
 * The outlets that publish their own back catalogue, and where it lives.
 *
 * The public web archive stopped answering us — it is somebody's free service
 * and it drops a client that has asked enough — so the record of earlier years
 * had no way in. But most of these newsrooms publish a sitemap: the same list
 * of addresses, served by the outlet itself, with the section and the date
 * spelled out in the path. It is a better source than the archive was, because
 * it is the publisher's own index rather than a third party's record of it.
 *
 * `index` is a sitemap index whose children hold the articles. `direct` is a
 * sitemap that holds them itself. Anything that needs a browser to render is
 * out of scope here; that is what the rendered-section collector is for.
 */

export interface SitemapSource {
  readonly outlet: string;
  readonly domain: string;
  readonly kind: 'index' | 'direct';
  readonly url: string;
  /** Only children whose address matches are followed, to spare the server. */
  readonly childPattern?: RegExp;
  /**
   * How many children one run reads. Most indexes list their newest first and
   * fourteen is the latest weeks; an outlet whose index is one file per month
   * is read whole, because the months are the point of it.
   */
  readonly maxChildren?: number;
  /** Addresses that are not reporting — e-paper, paid content, programme pages. */
  readonly skip?: RegExp;
}

/**
 * Which sitemaps, and why these.
 *
 * Opinión and El País publish one sitemap per month going back past 2020, and
 * La Razón one per thousand posts since its move to larazon.bo: those three are
 * a full record of every desk — health, schools, courts, sport, the city —
 * which the archive patterns, written for the business pages, never reached.
 * The rest publish only the last two days (a Google News sitemap); they are
 * here because they are the one source of the latest weeks that does not
 * depend on the public archive answering.
 */
export const SITEMAPS: readonly SitemapSource[] = [
  {
    outlet: 'LA RAZÓN',
    domain: 'larazon.bo',
    kind: 'index',
    url: 'https://larazon.bo/sitemap_index.xml',
    childPattern: /post-sitemap\d*\.xml$/u,
    maxChildren: 200,
    skip: /larazon\.bo\/(?:premium|marcas)\//u,
  },
  {
    outlet: 'EL DEBER',
    domain: 'eldeber.com.bo',
    kind: 'direct',
    url: 'https://eldeber.com.bo/sitemap-news.xml',
  },
  {
    outlet: 'OPINIÓN',
    domain: 'opinion.com.bo',
    kind: 'index',
    url: 'https://www.opinion.com.bo/sitemap.xml',
    childPattern: /sitemap\.(?:news\.xml|contents\.202[0-6]\.\d{2}\.\d+\.xml)\.gz$/u,
    maxChildren: 400,
    skip: /opinion\.com\.bo\/(?:album|video|blog)\//u,
  },
  {
    outlet: 'EL PAÍS',
    domain: 'elpais.bo',
    kind: 'index',
    url: 'https://elpais.bo/sitemaps/sitemap-news.xml',
    childPattern: /sitemap-news_202[0-6]-\d{2}\.xml$/u,
    maxChildren: 100,
  },
  {
    outlet: 'BRÚJULA DIGITAL',
    domain: 'brujuladigital.net',
    kind: 'direct',
    url: 'https://brujuladigital.net/sitemap-news.xml',
  },
  {
    outlet: 'RED UNO',
    domain: 'reduno.com.bo',
    kind: 'direct',
    url: 'https://www.reduno.com.bo/sitemap-news.xml',
    skip: /reduno\.com\.bo\/programa\//u,
  },
  {
    outlet: 'UNITEL',
    domain: 'unitel.bo',
    kind: 'direct',
    url: 'https://unitel.bo/sitemapforgoogle.xml',
    skip: /unitel\.bo\/noticias\/agencias\//u,
  },
  {
    outlet: 'VISIÓN 360',
    domain: 'vision360.bo',
    kind: 'index',
    url: 'https://www.vision360.bo/sitemap.xml',
    maxChildren: 40,
  },
];

/**
 * The day an address states, when it states one.
 *
 * Newsrooms write it four ways: as folders (`/economia/2025/02/01/slug`); as
 * the filing instant unpadded at the head of the slug (El Deber since 2025,
 * `/2025-10-1-19-37-11-slug`); as the head of a long publication stamp (Opinión
 * `/20260930215508996934.html`, Red Uno `-20261029235816`); or as a folder or
 * prefix of eight digits (Los Tiempos `/20170813/slug`, El País
 * `/20261030_slug`). A shorter run of digits is an article number, not a date,
 * and is left alone.
 *
 * A URL that states none is not dated by guessing here: a note filed under the
 * wrong year is worse for a reader comparing years than a note not there.
 */
const DATED: readonly RegExp[] = [
  /\/(20[12]\d)\/(\d{1,2})\/(\d{1,2})\//u,
  /\/(20[12]\d)-(\d{1,2})-(\d{1,2})(?:-\d{1,2}){3}-/u,
  /[/_-](20[12]\d)(\d{2})(\d{2})\d{6,}/u,
  /\/(20[12]\d)(\d{2})(\d{2})[/_]/u,
];

export function dateFromPath(url: string): string | null {
  for (const pattern of DATED) {
    const match = pattern.exec(url);
    const year = match?.[1];
    const rawMonth = match?.[2];
    const rawDay = match?.[3];
    const month = rawMonth?.padStart(2, '0');
    const day = rawDay?.padStart(2, '0');
    if (!year || !month || !day) continue;
    // No lower bound: a 2017 address has to answer 2017 so the collector drops
    // it, instead of falling back to the day the archive happened to capture it.
    if (year > '2027') continue;
    if (month < '01' || month > '12' || day < '01' || day > '31') continue;
    return `${year}-${month}-${day}`;
  }
  return null;
}

/** The section the address files the piece under, as the outlet named it. */
export function sectionFromPath(url: string, domain: string): string {
  const path = url.split(domain)[1] ?? '';
  const first = path.split('/').filter(Boolean)[0] ?? '';
  return first.replace(/[-_]/gu, ' ').slice(0, 60) || 'Portada';
}
