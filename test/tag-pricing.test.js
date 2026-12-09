'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { parseTagPricing, calculateTagOrderTotal } = require('../lib/tag-pricing');

test('does not enable label checkout when the unit price is missing', () => {
  assert.equal(parseTagPricing('', '0'), null);
  assert.equal(parseTagPricing(undefined, '0'), null);
});

test('parses a label price and defaults manual delivery to zero', () => {
  assert.deepEqual(parseTagPricing('18.50', ''), { unitPriceZarCents: 1850, deliveryZarCents: 0 });
});

test('rejects invalid or negative price settings', () => {
  assert.equal(parseTagPricing('not-a-price', '0'), null);
  assert.equal(parseTagPricing('-2', '0'), null);
  assert.equal(parseTagPricing('18', '-1'), null);
});

test('calculates a separate order total for one artwork', () => {
  assert.equal(calculateTagOrderTotal({ unitPriceZarCents: 1850, deliveryZarCents: 0, quantity: 5 }), 9250);
  assert.equal(calculateTagOrderTotal({ unitPriceZarCents: 1850, deliveryZarCents: 350, quantity: 2 }), 4050);
});

test('rejects non-integer and out-of-range quantities', () => {
  for (const quantity of [0, -1, 1.5, 51, NaN]) {
    assert.throws(() => calculateTagOrderTotal({ unitPriceZarCents: 1850, quantity }), RangeError);
  }
});

test('rejects totals below the payment provider minimum', () => {
  assert.throws(() => calculateTagOrderTotal({ unitPriceZarCents: 50, quantity: 1 }), /below the payment provider minimum/);
});
