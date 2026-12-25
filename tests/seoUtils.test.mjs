import test from 'node:test';
import assert from 'node:assert/strict';
import { loadEsm } from './helpers/loadEsm.mjs';

const {
  generateSlug,
  analyzeTitle,
  analyzeDescription,
  analyzeHeadings,
  analyzeInternalLinks,
  calculateSEOscore,
} = await loadEsm('../frontend/utils/seoUtils.js');

test('generateSlug lowercases, hyphenates and trims', () => {
  assert.equal(generateSlug('Hello, World!'), 'hello-world');
  assert.equal(generateSlug('  Soy_Candle   100% Natural  '), 'soy-candle-100-natural');
  assert.equal(generateSlug('---'), '');
});

test('analyzeTitle flags short and long titles', () => {
  const short = analyzeTitle('Candle');
  assert.equal(short.isTooShort, true);
  assert.equal(short.isOptimal, false);
  assert.ok(short.recommendations.some((r) => /too short/i.test(r)));

  const good = analyzeTitle('Soy Candle - Hand Poured in Leeds, 200g');
  assert.equal(good.isOptimal, true);
  assert.equal(good.isTooShort, false);
  assert.equal(good.isTooLong, false);

  const long = analyzeTitle('a'.repeat(61));
  assert.equal(long.isTooLong, true);
});

test('analyzeDescription uses the 120-160 character band', () => {
  const good = analyzeDescription('b'.repeat(140));
  assert.equal(good.isOptimal, true);

  const tooShort = analyzeDescription('b'.repeat(119));
  assert.equal(tooShort.isTooShort, true);

  const tooLong = analyzeDescription('b'.repeat(161));
  assert.equal(tooLong.isTooLong, true);
});

test('analyzeHeadings detects missing H1 and broken hierarchy', () => {
  const noH1 = analyzeHeadings([
    { level: 2, text: 'Ingredients' },
    { level: 3, text: 'Wax' },
  ]);
  assert.equal(noH1.h1Count, 0);
  assert.ok(noH1.issues.some((i) => /No H1/.test(i)));
  assert.equal(noH1.isValid, false);

  const skipped = analyzeHeadings([
    { level: 1, text: 'Home' },
    { level: 3, text: 'Skipped H2' },
  ]);
  assert.ok(skipped.issues.some((i) => /hierarchy/i.test(i)));

  const valid = analyzeHeadings([
    { level: 1, text: 'Home' },
    { level: 2, text: 'Products' },
    { level: 3, text: 'Candles' },
  ]);
  assert.equal(valid.isValid, true);
  assert.deepEqual(valid.issues, []);
});

test('analyzeInternalLinks separates internal from external links', () => {
  const links = [
    { href: '/products/soy-candle' },
    { href: 'https://example.com/page' },
    { href: 'https://other.site/x' },
  ];
  const result = analyzeInternalLinks(links, 'https://example.com/');
  assert.equal(result.totalLinks, 3);
  assert.equal(result.internalLinks, 2);
  assert.equal(result.externalLinks, 1);
  assert.equal(result.internalLinkRatio, (2 / 3) * 100);
});

test('calculateSEOscore gives 100 for a fully optimal page', () => {
  const analysis = {
    title: { isOptimal: true },
    description: { isOptimal: true },
    keywords: { candle: { isOptimal: true }, wax: { isOptimal: true } },
    headings: { isValid: true, issues: [] },
    links: { internalLinkRatio: 80 },
    images: { isOptimized: true, issues: [] },
    content: { wordCount: 500 },
  };
  assert.equal(calculateSEOscore(analysis), 100);
});

test('calculateSEOscore penalises a poor page', () => {
  const analysis = {
    title: { isTooShort: true },
    description: { isTooShort: true },
    keywords: { candle: { isOptimal: false } },
    headings: { isValid: false, issues: ['No H1 heading found', 'Broken'] },
    links: { internalLinkRatio: 10 },
    images: { isOptimized: false, issues: ['a', 'b'] },
    content: { wordCount: 50 },
  };
  const score = calculateSEOscore(analysis);
  assert.ok(score < 30, `expected a low score, got ${score}`);
});
