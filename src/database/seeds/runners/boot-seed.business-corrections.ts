import type { Sequelize, Transaction } from 'sequelize';

/**
 * Lecturas equivocadas del ránking de Impuestos que ya entraron a las bases.
 *
 * Corregir la semilla no basta: la carga sólo agrega, así que la fila mal leída
 * seguiría publicada al lado de la correcta. Se marca como reemplazada por la
 * lectura buena del mismo documento y de la misma gestión; la evidencia queda.
 *
 * 2018: el puesto 1 salió como «Bolivianos». El cuadro 13 de la memoria (pág. 46)
 * imprime «YACIMIENTOS PETROLÍFEROS FISCALES / BOLIVIANOS» en dos renglones y el
 * lector perdía el primero. La cifra de la gestión anterior de esa fila (6.843,5)
 * es la que la memoria 2017 da a YPFB, y la memoria 2019 le da a YPFB 7.977,9 en
 * 2018 contra los 7.977,8 de la fila.
 */
export const MISREAD_RANKING_READINGS = ['RANK', 'PAID', 'SHARE'].map((measure) => ({
  documentSha256: '60f9fc1975fd571215d3719f982a01bf4ab8646f6b048c3dc604745972b5d97a',
  period: '2018',
  misread: `TAXTOP_${measure}_BOLIVIANOS`,
  corrected: `TAXTOP_${measure}_YACIMIENTOS_PETROLIFEROS_FISCALES_BOLIVIANOS`,
}));

/**
 * Marca cada lectura equivocada como reemplazada. Repetirlo no cambia nada, y en
 * una base que nunca tuvo la fila mala no toca ninguna.
 *
 * Se entra por el artefacto, que está indexado: buscar el código dentro del
 * contenido recorrería todas las observaciones del corpus.
 */
export async function supersedeMisreadRankings(
  database: Sequelize,
  transaction: Transaction,
  readings: typeof MISREAD_RANKING_READINGS = MISREAD_RANKING_READINGS,
): Promise<void> {
  for (const reading of readings) {
    await database.query(
      `
      UPDATE intelligence.fact_claim old SET superseded_by_claim_id = fresh.fact_claim_id
      FROM provenance.source_artifact artifact,
           intelligence.raw_observation prior,
           intelligence.raw_observation target,
           intelligence.fact_claim fresh
      WHERE artifact.sha256 = :documentSha256
        AND prior.source_artifact_id = artifact.source_artifact_id
        AND target.source_artifact_id = artifact.source_artifact_id
        AND prior.payload_json #>> '{measures,0,indicatorCode}' = :misread
        AND target.payload_json #>> '{measures,0,indicatorCode}' = :corrected
        AND prior.payload_json ->> 'period' = :period
        AND target.payload_json ->> 'period' = :period
        AND old.raw_observation_id = prior.raw_observation_id
        AND fresh.raw_observation_id = target.raw_observation_id
        AND old.superseded_by_claim_id IS NULL`,
      { replacements: { ...reading }, transaction },
    );
  }
}
