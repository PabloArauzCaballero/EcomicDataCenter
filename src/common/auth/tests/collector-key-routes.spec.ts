import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { IntelligenceController } from '../../../modules/intelligence/intelligence.controller';
import { ProvenanceController } from '../../../modules/provenance/provenance.controller';
import { COLLECTOR_KEY_ROUTE } from '../auth.decorators';

/** Handlers of a controller carrying the collector-key mark. */
function markedHandlers(controller: { prototype: object }): string[] {
  return Object.getOwnPropertyNames(controller.prototype)
    .filter((name) => name !== 'constructor')
    .filter((name) => {
      const handler = (controller.prototype as Record<string, unknown>)[name];
      return (
        typeof handler === 'function' && Reflect.getMetadata(COLLECTOR_KEY_ROUTE, handler) === true
      );
    })
    .sort();
}

function sourceFiles(directory: string): string[] {
  return readdirSync(directory).flatMap((entry) => {
    const path = join(directory, entry);
    if (statSync(path).isDirectory()) return entry === 'tests' ? [] : sourceFiles(path);
    return path.endsWith('.ts') ? [path] : [];
  });
}

describe('routes that accept the shared collector key', () => {
  it('are exactly the four ingestion calls the daily collector makes', () => {
    expect(markedHandlers(ProvenanceController)).toEqual(['registerArtifact']);
    expect(markedHandlers(IntelligenceController)).toEqual(['complete', 'openRun', 'submit']);
  });

  it('are declared nowhere else in the service', () => {
    const root = join(__dirname, '..', '..', '..');
    const usages = sourceFiles(root)
      .filter((file) => readFileSync(file, 'utf8').includes('@AcceptsCollectorKey()'))
      .map((file) => relative(root, file).split(sep).join('/'))
      .sort();

    expect(usages).toEqual([
      'modules/intelligence/intelligence.controller.ts',
      'modules/provenance/provenance.controller.ts',
    ]);
  });
});
