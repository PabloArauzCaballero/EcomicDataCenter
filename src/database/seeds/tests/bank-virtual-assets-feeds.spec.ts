import { bankVirtualAssetsSchema } from '../schemas/bank-virtual-assets.schema';
import { mergeSeed, readQuoteFeed } from '../../../../scripts/banks/bank-readings';
import { QUOTE_FEEDS } from '../../../../scripts/banks/bank-sources';

/** The prices a bank publishes itself: its quotation file and the ticker of its home page. */
describe('a quotation the bank publishes in its own file', () => {
  const feed = QUOTE_FEEDS.find((one) => one.bank === 'BISA');
  if (!feed) throw new Error('falta el archivo de BISA');
  const now = new Date('2026-10-01T20:40:00Z');
  /* El archivo de verdad, el 2026-10-01 20:50 GMT, recortado a lo que lee el colector. */
  const xml = (usdt: string) =>
    Buffer.from(
      `<?xml version="1.0" encoding="UTF-8"?><soapenv:Envelope><soapenv:Body><ns1:ObtenerCotizacionResponse><ns1:Cotizaciones>` +
        `<ns1:Cotizacion><ns1:Moneda>USD</ns1:Moneda><ns1:MonedaCambio>BOB</ns1:MonedaCambio><ns1:ValorCompra>11.30</ns1:ValorCompra><ns1:ValorVenta>12.30</ns1:ValorVenta></ns1:Cotizacion>` +
        usdt +
        `<ns1:Cotizacion><ns1:Moneda>UST</ns1:Moneda><ns1:MonedaCambio>USD</ns1:MonedaCambio><ns1:ValorCompra>0.9999</ns1:ValorCompra><ns1:ValorVenta>0</ns1:ValorVenta></ns1:Cotizacion>` +
        `</ns1:Cotizaciones></ns1:ObtenerCotizacionResponse></soapenv:Body></soapenv:Envelope>`,
    );
  const usdt = (buy: string, sell: string) =>
    `<ns1:Cotizacion><ns1:Moneda>UST</ns1:Moneda><ns1:MonedaCambio>BOB</ns1:MonedaCambio><ns1:ValorCompra>${buy}</ns1:ValorCompra><ns1:ValorVenta>${sell}</ns1:ValorVenta></ns1:Cotizacion>`;

  it('puts what the bank sells on the side the client pays, and what it buys on the side the client receives', () => {
    const byCode = new Map(
      readQuoteFeed(feed, xml(usdt('11.15', '12.20')), '2026-10-01', now).map((one) => [
        one.indicatorCode,
        one.point,
      ]),
    );
    // El banco COMPRA a 11.15: el cliente que vende recibe 11.15. El banco VENDE a 12.20: el cliente paga 12.20.
    expect(byCode.get('VASP_BISA_USDT_QUOTE_CLIENT_BUYS')?.value).toBe('12.20');
    expect(byCode.get('VASP_BISA_USDT_QUOTE_CLIENT_SELLS')?.value).toBe('11.15');
    for (const point of byCode.values()) {
      expect(point.basis).toBe('OFFICIAL_FEED');
      expect(point.sourceUrl).toBe('https://sjoven.bisa.com/assets/cotizaciones.xml');
      expect(point.excerpt).toContain('<ns1:Moneda>UST</ns1:Moneda>');
    }
  });

  it('reads UST against BOB and not the dollar or UST against USD that sit around it', () => {
    const [buys] = readQuoteFeed(feed, xml(usdt('11.15', '12.20')), '2026-10-01', now);
    expect(buys?.point.value).not.toBe('12.30');
    expect(buys?.point.value).not.toBe('0.9999');
  });

  it('refuses a file without the pair, or with a price that is not one', () => {
    expect(() => readQuoteFeed(feed, xml(''), '2026-10-01', now)).toThrow(/no trae UST\/BOB/u);
    expect(() => readQuoteFeed(feed, xml(usdt('0', '12.20')), '2026-10-01', now)).toThrow(
      /compra y una venta/u,
    );
    expect(() => readQuoteFeed(feed, xml(usdt('11.15', '')), '2026-10-01', now)).toThrow(
      /compra y una venta/u,
    );
    expect(() => readQuoteFeed(feed, Buffer.from('<html>403</html>'), '2026-10-01', now)).toThrow();
  });

  it('enters the seed as a valid quotation, and the same value twice in a day leaves it alone', () => {
    const first = mergeSeed(
      [],
      readQuoteFeed(feed, xml(usdt('11.15', '12.20')), '2026-10-01', now),
    );
    expect(() => bankVirtualAssetsSchema.parse({ series: first })).not.toThrow();
    const again = mergeSeed(
      first,
      readQuoteFeed(
        feed,
        xml(usdt('11.15', '12.20')),
        '2026-10-01',
        new Date('2026-10-01T22:00:00Z'),
      ),
    );
    expect(JSON.stringify(again)).toBe(JSON.stringify(first));
    const moved = mergeSeed(
      first,
      readQuoteFeed(feed, xml(usdt('11.20', '12.25')), '2026-10-01', now),
    );
    const buys = moved.find((one) => one.indicatorCode === 'VASP_BISA_USDT_QUOTE_CLIENT_BUYS');
    expect(buys?.points).toHaveLength(1);
    expect(buys?.points[0]?.value).toBe('12.25');
  });

  it('is the only basis, besides a capture, that a price may carry', () => {
    const [buys] = mergeSeed(
      [],
      readQuoteFeed(feed, xml(usdt('11.15', '12.20')), '2026-10-01', now),
    ).filter((one) => one.kind === 'QUOTE');
    if (!buys) throw new Error('falta la serie');
    const announced = {
      ...buys,
      points: buys.points.map((p) => ({ ...p, basis: 'ANNOUNCEMENT' as const })),
    };
    expect(() => bankVirtualAssetsSchema.parse({ series: [announced] })).toThrow();
    const offered = mergeSeed([], []).find((one) => one.kind === 'OFFERED');
    const feedOnService = offered
      ? {
          ...offered,
          points: offered.points.map((p) => ({ ...p, basis: 'OFFICIAL_FEED' as const })),
        }
      : undefined;
    expect(feedOnService).toBeDefined();
    expect(() => bankVirtualAssetsSchema.parse({ series: [feedOnService] })).toThrow();
  });
});

describe('a quotation the bank writes in the ticker of its home page', () => {
  const feed = QUOTE_FEEDS.find((one) => one.bank === 'BCP');
  if (!feed) throw new Error('falta la cinta del BCP');
  const now = new Date('2026-10-04T00:14:00Z');
  /* La cinta de verdad, www.bcp.com.bo el 2026-10-04 00:14 GMT; el relleno lleva la página por encima del umbral. */
  const page = (ticker: string) =>
    Buffer.from(
      `<html><body><div class="marquee-container"><div class="marquee-content">` +
        `<span>Dólar Compra: 11.50</span>\r\n | <span>Dólar Venta: 12.30</span>\r\n | <span>UFV: 3.35273</span>\r\n | ` +
        ticker +
        `</div></div>${'<p>Banco de Crédito de Bolivia</p>'.repeat(200)}</body></html>`,
    );
  const both = '<span>USDT Venta: 12.20</span>\r\n | <span>USDT Compra: 11.90</span>';

  it('puts what the bank sells on the side the client pays, and quotes the ticker as it reads', () => {
    const byCode = new Map(
      readQuoteFeed(feed, page(both), '2026-10-03', now).map((one) => [
        one.indicatorCode,
        one.point,
      ]),
    );
    expect(byCode.get('VASP_BCP_USDT_QUOTE_CLIENT_BUYS')?.value).toBe('12.20');
    expect(byCode.get('VASP_BCP_USDT_QUOTE_CLIENT_SELLS')?.value).toBe('11.90');
    for (const point of byCode.values()) {
      expect(point.basis).toBe('OFFICIAL_FEED');
      expect(point.sourceUrl).toBe('https://www.bcp.com.bo/');
      expect(point.excerpt).toBe('USDT Venta: 12.20 | USDT Compra: 11.90');
    }
  });

  it('does not take the dollar of the same ticker for the token', () => {
    const values = readQuoteFeed(feed, page(both), '2026-10-03', now).map((one) => one.point.value);
    expect(values).not.toContain('12.30');
    expect(values).not.toContain('11.50');
  });

  it('writes only the side an older ticker carried', () => {
    const [only, ...rest] = readQuoteFeed(
      feed,
      page('<span>USDT Venta: 17.4</span>'),
      '2025-06-05',
      now,
    );
    expect(rest).toHaveLength(0);
    expect(only?.indicatorCode).toBe('VASP_BCP_USDT_QUOTE_CLIENT_BUYS');
    expect(only?.point.value).toBe('17.4');
  });

  it('keeps the archived copy it was read from as the source', () => {
    const archived = 'https://web.archive.org/web/20250605000000/https://www.bcp.com.bo/';
    const [one] = readQuoteFeed(feed, page(both), '2025-06-05', now, archived);
    expect(one?.point.sourceUrl).toBe(archived);
  });

  it('refuses a page without the ticker, or a figure that is not a price', () => {
    expect(() => readQuoteFeed(feed, page(''), '2026-10-03', now)).toThrow(
      /no trae la cotización/u,
    );
    expect(() =>
      readQuoteFeed(feed, page('<span>USDT Venta: 0</span>'), '2026-10-03', now),
    ).toThrow(/no es un precio/u);
  });

  it('enters the seed as a valid quotation', () => {
    const merged = mergeSeed([], readQuoteFeed(feed, page(both), '2026-10-03', now));
    expect(() => bankVirtualAssetsSchema.parse({ series: merged })).not.toThrow();
  });
});
