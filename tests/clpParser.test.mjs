import test from 'node:test';
import assert from 'node:assert/strict';
import { loadEsm } from './helpers/loadEsm.mjs';

const { parseClpSheet } = await loadEsm('../frontend/utils/clpParser.js');

test('parseClpSheet rejects empty input', () => {
  const { values, summary } = parseClpSheet('');
  assert.equal(values, null);
  assert.match(summary.error, /Nothing to parse/);
});

test('parseClpSheet extracts signal word, pictograms, H and P codes', () => {
  const text = [
    'Signal word: DANGER',
    'GHS02 GHS07',
    'H317 H226',
    'P102 P201 P280',
  ].join('\n');
  const { values, summary } = parseClpSheet(text);

  assert.equal(values.clp_signal_word, 'DANGER');
  assert.deepEqual(values.clp_hazard_pictograms, ['GHS02', 'GHS07']);
  // Codes are de-duplicated, order of appearance preserved.
  assert.deepEqual(values.clp_hazard_statements, ['H317', 'H226']);
  assert.deepEqual(values.clp_precautionary_statements, ['P102', 'P201', 'P280']);
  assert.equal(summary.signalWord, 'DANGER');
});

test('parseClpSheet de-duplicates repeated codes', () => {
  const { values } = parseClpSheet('H317 H317 H226 H317');
  assert.deepEqual(values.clp_hazard_statements, ['H317', 'H226']);
});

test('parseClpSheet detects declared allergens and canonicalises aliases', () => {
  const text = 'Contains Limonene, Linalool and Oakmoss extract.';
  const { values } = parseClpSheet(text);
  const allergens = values.clp_allergens.split(', ');
  assert.ok(allergens.includes('Limonene'));
  assert.ok(allergens.includes('Linalool'));
  // Oakmoss is canonicalised to its EU Annex III name.
  assert.ok(allergens.includes('Evernia Prunastri (Oakmoss)'));
});

test('parseClpSheet strips pasted HTML markup', () => {
  const text = '<p>Warning</p><span>H315</span>&amp;GHS05';
  const { values } = parseClpSheet(text);
  assert.equal(values.clp_signal_word, 'WARNING');
  assert.deepEqual(values.clp_hazard_statements, ['H315']);
  assert.deepEqual(values.clp_hazard_pictograms, ['GHS05']);
});

test('parseClpSheet reports an error summary when nothing is recognised', () => {
  const { values, summary } = parseClpSheet('just some ordinary prose with no codes');
  assert.ok(values); // values object still returned, all fields empty
  assert.equal(values.clp_signal_word, '');
  assert.deepEqual(values.clp_hazard_pictograms, []);
  assert.match(summary.error, /No CLP elements recognised/);
});
