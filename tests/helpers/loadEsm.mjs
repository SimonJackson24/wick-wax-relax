// Loads a pure ESM .js file (no "type": "module" in its package.json) as an
// ES module by reading it and importing it through a data: URL. The files
// under test have no relative imports, so this is safe.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

export async function loadEsm(relativePath) {
  // relativePath is resolved against the tests/ directory.
  const url = new URL(relativePath, new URL('../', import.meta.url));
  const src = readFileSync(fileURLToPath(url), 'utf8');
  const dataUrl = `data:text/javascript;base64,${Buffer.from(src, 'utf8').toString('base64')}`;
  return import(dataUrl);
}
