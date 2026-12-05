import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const ENGINE_DIR = path.join(ROOT, 'activities', 'pool', 'engine');

const FORBIDDEN_GLOBALS = [
  /\bwindow\b/,
  /\bdocument\b/,
  /\bnavigator\b/,
  /\bprocess\b/,
  /\bBuffer\b/,
  /\brequire\s*\(/,
  /\bMath\.random\b/,
  /\bDate\b/,
  /\bsetTimeout\b/,
  /\bsetInterval\b/,
  /\bperformance\b/,
  /\bfetch\s*\(/,
];

const IMPORT_RE = /^\s*(?:import|export)\s+(?:[^'"]*\s+from\s+)?['"]([^'"]+)['"]/gm;

describe('pool engine purity', () => {
  const files = fs.readdirSync(ENGINE_DIR).filter((f) => f.endsWith('.js')).sort();

  it('contains all expected pure engine modules', () => {
    assert.deepEqual(files, [
      'aim.js',
      'constants.js',
      'index.js',
      'physics.js',
      'prng.js',
      'protocol.js',
      'rules.js',
      'table.js',
      'vector.js',
    ]);
  });

  for (const file of files) {
    it(`${file} has only relative imports and no DOM/Node/nondeterministic globals`, () => {
      const src = fs.readFileSync(path.join(ENGINE_DIR, file), 'utf8');
      const noComments = src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');

      for (const m of noComments.matchAll(IMPORT_RE)) {
        const spec = m[1];
        assert.ok(spec.startsWith('./') || spec.startsWith('../'), `${file} has non-relative import: ${spec}`);
        assert.ok(!spec.includes('..'), `${file} escapes engine directory: ${spec}`);
      }

      for (const re of FORBIDDEN_GLOBALS) {
        assert.ok(!re.test(noComments), `${file} references forbidden global matching ${re}`);
      }
    });
  }
});
