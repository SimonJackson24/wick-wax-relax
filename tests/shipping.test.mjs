import test from 'node:test';
import assert from 'node:assert/strict';
import { loadEsm } from './helpers/loadEsm.mjs';

const {
  isWorkingDay,
  getShippingOptions,
  getShippingCost,
} = await loadEsm('../frontend/utils/shipping.js');

test('isWorkingDay treats Mon-Sat as working days and Sunday as not', () => {
  // 2026-01-04 is a Sunday, 2026-01-05 a Monday, 2026-01-10 a Saturday.
  assert.equal(isWorkingDay(new Date(2026, 0, 4)), false);
  assert.equal(isWorkingDay(new Date(2026, 0, 5)), true);
  assert.equal(isWorkingDay(new Date(2026, 0, 10)), true);
});

test('getShippingOptions offers free next day over the £40 threshold', () => {
  const { options, freeShippingThreshold } = getShippingOptions(50);
  assert.equal(freeShippingThreshold, 40);
  assert.equal(options[0].id, 'free_next_day');
  assert.equal(options[0].price, 0);
  assert.equal(options[0].priceLabel, 'FREE');
});

test('getShippingOptions below threshold marks next day as best deal with a note', () => {
  const { options } = getShippingOptions(10);
  assert.equal(options[0].id, 'next_day');
  assert.equal(options[0].bestDeal, true);
  assert.equal(options[1].bestDeal, false);
  assert.equal(options[0].thresholdNote, 'Spend £30.00 more for free next-day delivery');
});

test('getShippingOptions at exactly the threshold gets free shipping', () => {
  const { options } = getShippingOptions(40);
  assert.equal(options[0].id, 'free_next_day');
});

test('getShippingCost is free at/above £40 and £2.99 below', () => {
  assert.equal(getShippingCost(40), 0);
  assert.equal(getShippingCost(100), 0);
  assert.equal(getShippingCost(39.99), 2.99);
  assert.equal(getShippingCost(0), 2.99);
});
