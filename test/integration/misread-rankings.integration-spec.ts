import { QueryTypes, type Sequelize } from 'sequelize';
import {
  MISREAD_RANKING_READINGS,
  supersedeMisreadRankings,
} from '../../src/database/seeds/runners/boot-seed.business-corrections';
import { createIntegrationDatabase, describeIntegration, truncateAll } from './database.harness';

const ORGANIZATION_ID = '97000000-0000-4000-8000-000000000001';
const AGENT_ID = '97000000-0000-4000-8000-000000000002';
const RUN_ID = '97000000-0000-4000-8000-000000000003';
const SOURCE_ID = '97000000-0000-4000-8000-000000000004';
const ARTIFACT_ID = '97000000-0000-4000-8000-000000000005';

/** La fila mal leída deja de estar vigente y queda apuntando a la buena. */
describeIntegration('lecturas mal leídas del ránking de Impuestos', () => {
  let database: Sequelize;
  // Una huella que ninguna semilla trae: el artefacto de prueba queda en la base
  // y no debe confundirse con la memoria de verdad.
  const reading = { ...MISREAD_RANKING_READINGS[0]!, documentSha256: '9'.repeat(64) };

  beforeAll(async () => {
    database = createIntegrationDatabase();
    await truncateAll(database);
    await database.query(
      `INSERT INTO provenance.organization VALUES
       (:organizationId, NULL, 'IT-TAX-ORG', 'Integration Tax', 'IT', 'PUBLIC', 'BO', true, true, '2020-01-01', NULL)
       ON CONFLICT DO NOTHING`,
      { replacements: { organizationId: ORGANIZATION_ID } },
    );
    await database.query(
      `INSERT INTO provenance.source VALUES
       (:sourceId, :organizationId, NULL, 'IT-TAX-SRC', 'Integration Tax Source', 'OFFICIAL', 'API',
        NULL, NULL, NULL, NULL, true) ON CONFLICT DO NOTHING`,
      { replacements: { sourceId: SOURCE_ID, organizationId: ORGANIZATION_ID } },
    );
    await database.query(
      `INSERT INTO provenance.source_artifact VALUES
       (:artifactId, :sourceId, 'DOCUMENT', NULL, NULL, 'mock://tax', 'application/pdf', :sha,
        NULL, now(), NULL, '{}'::jsonb) ON CONFLICT DO NOTHING`,
      {
        replacements: {
          artifactId: ARTIFACT_ID,
          sourceId: SOURCE_ID,
          sha: reading.documentSha256,
        },
      },
    );
    await database.query(
      `INSERT INTO intelligence.ai_agent VALUES
       (:agentId, :organizationId, 'IT-TAX-AGENT', 'Integration Agent', 'SECTOR', 'anthropic',
        'claude-opus-4-8', NULL, 'v1', 'v1', NULL, '{}'::jsonb, 'ACTIVE', NULL, true)`,
      { replacements: { agentId: AGENT_ID, organizationId: ORGANIZATION_ID } },
    );
    await database.query(
      `INSERT INTO intelligence.agent_run VALUES
       (:runId, :agentId, 'it-tax', 'SCHEDULED', 1, 'RUNNING', now(), NULL,
        0, 0, 0, 0, 0, 0, NULL, NULL, NULL, 'v1', 'v1')`,
      { replacements: { runId: RUN_ID, agentId: AGENT_ID } },
    );
  });

  afterAll(async () => {
    await truncateAll(database);
    await database.close();
  });

  async function file(claimId: string, code: string, hash: string): Promise<void> {
    await database.transaction(async (transaction) => {
      const [raw] = await database.query<{ id: string }>(
        `INSERT INTO intelligence.raw_observation
           (agent_run_id, source_artifact_id, payload_json, payload_hash, received_at, processing_status)
         VALUES (:runId, :artifactId, CAST(:payload AS jsonb), :hash, now(), 'NORMALIZED')
         RETURNING raw_observation_id::text AS id`,
        {
          type: QueryTypes.SELECT,
          transaction,
          replacements: {
            runId: RUN_ID,
            artifactId: ARTIFACT_ID,
            hash,
            payload: JSON.stringify({ period: '2018', measures: [{ indicatorCode: code }] }),
          },
        },
      );
      await database.query(
        `INSERT INTO intelligence.fact_claim
           (fact_claim_id, agent_run_id, raw_observation_id, claim_type, assertion, event_date,
            confidence_level, confidence_score, impact_level, time_horizon, status, content_hash, created_at)
         VALUES (:claimId, :runId, :rawId, 'INDICATOR_READING', :code, '2018-12-31',
            'HIGH', 0.9, 'HIGH', 'STRUCTURAL', 'PUBLISHED', :hash, now())`,
        { transaction, replacements: { claimId, runId: RUN_ID, rawId: raw!.id, code, hash } },
      );
      await database.query(
        `INSERT INTO intelligence.claim_evidence
           (fact_claim_id, source_artifact_id, excerpt, excerpt_hash, locator, retrieved_at)
         VALUES (:claimId, :artifactId, 'BOLIVIANOS 7.977,8', :hash, 'mock://tax', now())`,
        { transaction, replacements: { claimId, artifactId: ARTIFACT_ID, hash } },
      );
    });
  }

  it('apunta la fila mala a la buena y repetirlo no cambia nada', async () => {
    const wrong = '97000000-0000-4000-8000-00000000000a';
    const right = '97000000-0000-4000-8000-00000000000b';
    await file(wrong, reading.misread, 'd'.repeat(64));
    await file(right, reading.corrected, 'e'.repeat(64));

    for (let run = 0; run < 2; run += 1) {
      await database.transaction((transaction) =>
        supersedeMisreadRankings(database, transaction, [reading]),
      );
    }

    const rows = await database.query<{ id: string; replaced_by: string | null }>(
      `SELECT fact_claim_id AS id, superseded_by_claim_id AS replaced_by
       FROM intelligence.fact_claim WHERE fact_claim_id IN (:ids) ORDER BY fact_claim_id`,
      { type: QueryTypes.SELECT, replacements: { ids: [wrong, right] } },
    );
    expect(rows).toEqual([
      { id: wrong, replaced_by: right },
      { id: right, replaced_by: null },
    ]);
  });
});
