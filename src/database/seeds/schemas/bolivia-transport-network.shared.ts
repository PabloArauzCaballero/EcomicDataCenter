import { z } from 'zod';

/** What the geometry layers and the road transport figures both declare. */
export const DEPARTMENTS = [
  'BENI',
  'CHUQUISACA',
  'COCHABAMBA',
  'LA_PAZ',
  'ORURO',
  'PANDO',
  'POTOSI',
  'SANTA_CRUZ',
  'TARIJA',
] as const;

export const sha256 = z.string().regex(/^[a-f0-9]{64}$/u);
