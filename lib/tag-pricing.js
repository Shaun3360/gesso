'use strict';

function parseTagPricing(unitValue, deliveryValue = '0') {
  if (unitValue === undefined || unitValue === null || String(unitValue).trim() === '') return null;
  if (deliveryValue === undefined || deliveryValue === null || String(deliveryValue).trim() === '') deliveryValue = '0';
  const unit = Number(unitValue);
  const delivery = Number(deliveryValue);
  if (!Number.isFinite(unit) || unit <= 0 || !Number.isFinite(delivery) || delivery < 0) return null;
  const unitPriceZarCents = Math.round(unit * 100);
  const deliveryZarCents = Math.round(delivery * 100);
  if (!Number.isSafeInteger(unitPriceZarCents) || !Number.isSafeInteger(deliveryZarCents) || unitPriceZarCents <= 0) return null;
  return { unitPriceZarCents, deliveryZarCents };
}

function calculateTagOrderTotal({ unitPriceZarCents, deliveryZarCents = 0, quantity, maxQuantity = 50 }) {
  if (!Number.isSafeInteger(unitPriceZarCents) || unitPriceZarCents <= 0) {
    throw new TypeError('A valid printed-label unit price is required.');
  }
  if (!Number.isSafeInteger(deliveryZarCents) || deliveryZarCents < 0) {
    throw new TypeError('Delivery must be zero or a positive amount in cents.');
  }
  if (!Number.isInteger(quantity) || quantity < 1 || quantity > maxQuantity) {
    throw new RangeError(`Choose between 1 and ${maxQuantity} labels for this artwork.`);
  }
  const amountZarCents = unitPriceZarCents * quantity + deliveryZarCents;
  if (!Number.isSafeInteger(amountZarCents) || amountZarCents < 100) {
    throw new RangeError('The label order total is below the payment provider minimum.');
  }
  return amountZarCents;
}

module.exports = { parseTagPricing, calculateTagOrderTotal };
