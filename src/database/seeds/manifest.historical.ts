import type { SeedPackageDeclaration } from './schemas/seed-manifest.schema';

/** The shape every historical corpus of the manifest shares. */
export const historical = (
  code: string,
  label: string,
  files: readonly string[],
  /*
   * La version se sube a mano cuando los archivos del paquete cambian, y el
   * registro de siembra es quien lo exige: su clave unica es destino, paquete y
   * version, y la fila solo se actualiza cuando la huella coincide. Dejar la
   * version quieta despues de cambiar el corpus deja al portal enseñando la
   * huella anterior como si nada hubiera entrado.
   */
  version = '1.0.0',
): SeedPackageDeclaration => ({
  code,
  version,
  kind: 'HISTORICAL_DATA',
  files: [...files],
  dependsOn: [
    { code: 'core-catalogues', version: '1.0.0' },
    { code: 'collector-identities', version: '1.0.0' },
  ],
  minimumSchemaVersion: '0074',
  ownership: 'create_only',
  requiredFor: ['tablero-publico'],
  label,
});
