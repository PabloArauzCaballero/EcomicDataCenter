import type { Transaction } from 'sequelize';
import { reconcileExchangeRateHistory } from './boot-seed.exchange-rate-history';
import { reconcileCompanyFilings } from './boot-seed.company-filings';
import { reconcileCompanyFilingArchive } from './boot-seed.company-filings-archive';
import { reconcileCompanyFilingTexts } from './boot-seed.company-filing-texts';
import { reconcileAbiNews } from './boot-seed.abi-news';
import { reconcilePressCoverage } from './boot-seed.press-coverage';
import { reconcilePressArchive } from './boot-seed.press-archive';
import { reconcileSocialReadings } from './boot-seed.social-readings';
import { reconcileMacroAnnualHistory } from './boot-seed.macro-annual-history';
import { reconcileMarketPrices } from './boot-seed.market-prices';
import { reconcileBcbQuotes } from './boot-seed.bcb-quotes';
import { reconcileStablecoinBooks } from './boot-seed.stablecoin-books';
import { reconcileBoliviaPoi } from './boot-seed.bolivia-poi';
import { reconcileBoliviaNationalPoi } from './boot-seed.bolivia-national-poi';
import { reconcileUfvHistory } from './boot-seed.ufv-history';
import { reconcileBbvYields } from './boot-seed.bbv-yields';
import { reconcileCompositeIndices } from './boot-seed.composite-indices';
import { reconcileForeignTrade } from './boot-seed.foreign-trade';
import { reconcileMineralTrade } from './boot-seed.mineral-trade';
import { reconcileForeignTradeDetail } from './boot-seed.foreign-trade-detail';
import { reconcileAnnualActivities, reconcileAnnualRegisters } from './boot-seed.annual-register';
import {
  reconcileBusinessRankings,
  reconcileBusinessRegistry,
  reconcileBusinessWealth,
} from './boot-seed.business-fabric';
import { reconcileWorldBankPanel } from './boot-seed.worldbank-panel';
import { reconcileBoliviaRoadNetwork } from './boot-seed.bolivia-road-network';
import { reconcileBoliviaTransportNetwork } from './boot-seed.bolivia-transport-network';
import { reconcileExogenousPrices } from './boot-seed.exogenous-prices';
import { reconcileExogenousFactors } from './boot-seed.exogenous-factors';
import { reconcileIneTrade } from './boot-seed.ine-trade';
import { reconcileBankVirtualAssets } from './boot-seed.bank-virtual-assets';
import { reconcileBcbStatistics } from './boot-seed.bcb-statistics';
import { reconcileCompanySocial } from './boot-seed.company-social';
import { reconcileTiktokLive } from './boot-seed.tiktok-live';
import { reconcileTiktokVideos } from './boot-seed.tiktok-videos';
import { reconcileVehiclePrices } from './boot-seed.vehicle-prices';
import { reconcileAutomotiveStudy } from './boot-seed.automotive-study';
import { reconcilePublicAccounts } from './boot-seed.public-accounts';

/**
 * The heavy catalogues, by the name they can be asked for on their own.
 *
 * Every one of them is idempotent, so loading all of them is always correct and
 * is what happens by default. What it is not is quick: against a remote
 * database the full replay runs for well over ten minutes inside a single
 * transaction, and a load interrupted at minute nine rolls back the catalogue
 * somebody actually came to load. Naming them lets one be reloaded on its own
 * without replaying the other fourteen.
 *
 * The small catalogues above them — frequencies, units, territory, activities,
 * agent identities — always run: they are the rows every other catalogue points
 * at, and they cost nothing.
 */
export const SELECTABLE = [
  'exchange-rate-history',
  'macro-annual-history',
  'market-prices',
  'bcb-quotes',
  'stablecoin-books',
  'ufv-history',
  'bbv-yields',
  'composite-indices',
  'foreign-trade',
  'mineral-trade',
  'foreign-trade-detail',
  'annual-registers',
  'annual-activities',
  'business-registry',
  'business-rankings',
  'business-wealth',
  'company-filings',
  'company-filings-archive',
  'company-filing-texts',
  'abi-news',
  'press-coverage',
  'press-archive',
  'social-readings',
  'bolivia-poi',
  'bolivia-national-poi',
  'worldbank-panel',
  'bolivia-road-network',
  'exogenous-prices',
  'exogenous-factors',
  'ine-trade',
  'bank-virtual-assets',
  'bcb-statistics',
  'public-accounts',
  'bolivia-transport-network',
  'company-social',
  'tiktok-live',
  'tiktok-videos',
  'vehicle-prices',
  'automotive-study',
] as const;

export type Catalogue = (typeof SELECTABLE)[number];

/**
 * Cada catalogo con su nombre y su cargador, en el orden en que deben correr.
 *
 * El archivo de hechos relevantes va antes que sus textos, que se cuelgan de las
 * afirmaciones que aquel crea; el resto es independiente entre si.
 *
 * Los bancos van primero porque son quince filas y el despliegue del segundo
 * servidor se reinicia con cada lectura del dia, mucho antes de que la siembra
 * termine el corpus grande: detras de el, el panel de bancos no llegaba nunca.
 */
type Loader = (sourceId: string, transaction: Transaction) => Promise<unknown>;

export const LOADERS: ReadonlyArray<readonly [Catalogue, Loader]> = [
  ['bank-virtual-assets', reconcileBankVirtualAssets],
  // Doce mil series que se siembran en doce segundos: por la misma razón que los bancos van
  // delante de las cargas que tardan veinte minutos.
  ['bcb-statistics', reconcileBcbStatistics],
  // Unas dos mil filas por corrida: va delante de las cargas largas, como los bancos.
  ['company-social', reconcileCompanySocial],
  // Cientos de lives por mes, agregados: segundos, y va delante de las cargas largas.
  ['tiktok-live', reconcileTiktokLive],
  // Miles de videos en pocas cientos de observaciones: segundos, delante de las cargas largas.
  ['tiktok-videos', reconcileTiktokVideos],
  ['vehicle-prices', reconcileVehiclePrices],
  ['automotive-study', reconcileAutomotiveStudy],
  // Quinientas series y pocos miles de puntos: se siembran en segundos y van delante de las
  // cargas largas por la misma razón que los bancos y las estadisticas del Banco Central.
  ['public-accounts', reconcilePublicAccounts],
  // El tablero abre transporte como primera página del capítulo. No debe esperar a que el
  // replay atraviese el panel mundial y los corpus de comercio para recibir sus datos.
  ['bolivia-transport-network', reconcileBoliviaTransportNetwork],
  // El directorio y los cierres son datos públicos de primera pantalla. Conciliar este paquete
  // antes de los históricos largos evita que una actualización empresarial espere decenas de
  // minutos detrás de series que no cambiaron.
  ['business-registry', reconcileBusinessRegistry],
  ['abi-news', reconcileAbiNews],
  ['exchange-rate-history', reconcileExchangeRateHistory],
  ['macro-annual-history', reconcileMacroAnnualHistory],
  ['market-prices', reconcileMarketPrices],
  ['bcb-quotes', reconcileBcbQuotes],
  ['stablecoin-books', reconcileStablecoinBooks],
  ['ufv-history', reconcileUfvHistory],
  ['bbv-yields', reconcileBbvYields],
  ['composite-indices', reconcileCompositeIndices],
  ['foreign-trade', reconcileForeignTrade],
  ['mineral-trade', reconcileMineralTrade],
  ['foreign-trade-detail', reconcileForeignTradeDetail],
  ['annual-registers', reconcileAnnualRegisters],
  ['annual-activities', reconcileAnnualActivities],
  ['business-rankings', reconcileBusinessRankings],
  ['business-wealth', reconcileBusinessWealth],
  ['company-filings', reconcileCompanyFilings],
  ['company-filings-archive', reconcileCompanyFilingArchive],
  ['company-filing-texts', reconcileCompanyFilingTexts],
  ['press-coverage', reconcilePressCoverage],
  ['press-archive', reconcilePressArchive],
  ['social-readings', reconcileSocialReadings],
  ['worldbank-panel', reconcileWorldBankPanel],
  ['bolivia-poi', reconcileBoliviaPoi],
  ['bolivia-national-poi', reconcileBoliviaNationalPoi],
  ['bolivia-road-network', reconcileBoliviaRoadNetwork],
  ['exogenous-prices', reconcileExogenousPrices],
  ['exogenous-factors', reconcileExogenousFactors],
  ['ine-trade', reconcileIneTrade],
];
