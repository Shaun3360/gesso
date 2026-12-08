'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { verifyPaystackWebhookSignature } = require('../lib/paystack-webhook');

const rawBody = Buffer.from('{"event":"charge.success","data":{"reference":"gesso_test"}}');
const webhookSecret = 'whsec_gesso_test_secret';
const previousWebhookSecret = 'whsec_gesso_previous_secret';
const apiSecret = 'sk_test_gesso_legacy_secret';
const nowMs = 1_800_000_000_000;
const timestamp = String(Math.floor(nowMs / 1000));

function modernSignature(secret = webhookSecret, ts = timestamp) {
  const digest = crypto.createHmac('sha512', secret).update(ts).update('.').update(rawBody).digest('hex');
  return `t=${ts},v1=whk_test:${digest}`;
}

test('accepts a valid current Paystack-Signature header', () => {
  assert.equal(verifyPaystackWebhookSignature({
    rawBody,
    signatureHeader: modernSignature(),
    webhookSecret,
    apiSecret,
    nowMs
  }), true);
});

test('accepts the previous signing secret during key rotation when Paystack includes multiple v1 values', () => {
  const currentDigest = crypto.createHmac('sha512', webhookSecret).update(timestamp).update('.').update(rawBody).digest('hex');
  const previousDigest = crypto.createHmac('sha512', previousWebhookSecret).update(timestamp).update('.').update(rawBody).digest('hex');
  assert.equal(verifyPaystackWebhookSignature({
    rawBody,
    signatureHeader: `t=${timestamp},v1=whk_old:${previousDigest},v1=whk_new:${currentDigest}`,
    webhookSecret,
    previousWebhookSecret,
    nowMs
  }), true);
});

test('rejects an old timestamp', () => {
  const staleTimestamp = String(Math.floor(nowMs / 1000) - 301);
  assert.equal(verifyPaystackWebhookSignature({
    rawBody,
    signatureHeader: modernSignature(webhookSecret, staleTimestamp),
    webhookSecret,
    nowMs
  }), false);
});

test('rejects a signature for a different raw body', () => {
  const alteredBody = Buffer.from(`${rawBody.toString()} `);
  assert.equal(verifyPaystackWebhookSignature({
    rawBody: alteredBody,
    signatureHeader: modernSignature(),
    webhookSecret,
    nowMs
  }), false);
});

test('rejects a current header when its webhook signing secret is missing', () => {
  assert.equal(verifyPaystackWebhookSignature({
    rawBody,
    signatureHeader: modernSignature(),
    apiSecret,
    nowMs
  }), false);
});

test('continues to accept a valid legacy X-Paystack-Signature header', () => {
  const legacy = crypto.createHmac('sha512', apiSecret).update(rawBody).digest('hex');
  assert.equal(verifyPaystackWebhookSignature({
    rawBody,
    legacySignatureHeader: legacy,
    apiSecret,
    nowMs
  }), true);
});

test('rejects legacy signatures when the API secret is missing', () => {
  const legacy = crypto.createHmac('sha512', apiSecret).update(rawBody).digest('hex');
  assert.equal(verifyPaystackWebhookSignature({
    rawBody,
    legacySignatureHeader: legacy,
    nowMs
  }), false);
});
