'use strict';

const crypto = require('crypto');

function safeHexEqual(supplied, expected) {
  if (typeof supplied !== 'string' || !/^[a-f0-9]{128}$/i.test(supplied)) return false;
  if (typeof expected !== 'string' || !/^[a-f0-9]{128}$/i.test(expected)) return false;
  const suppliedBytes = Buffer.from(supplied, 'hex');
  const expectedBytes = Buffer.from(expected, 'hex');
  return suppliedBytes.length === expectedBytes.length
    && crypto.timingSafeEqual(suppliedBytes, expectedBytes);
}

/**
 * Verify Paystack's current timestamped Paystack-Signature header, or the
 * legacy X-Paystack-Signature header while an integration is migrating.
 * `rawBody` must be the exact Buffer received by Express before JSON parsing.
 */
function verifyPaystackWebhookSignature({
  rawBody,
  signatureHeader,
  legacySignatureHeader,
  webhookSecret,
  previousWebhookSecret,
  apiSecret,
  nowMs = Date.now(),
  toleranceSeconds = 300
}) {
  if (!Buffer.isBuffer(rawBody)) return false;

  if (typeof signatureHeader === 'string' && signatureHeader.trim()) {
    const webhookSecrets = [webhookSecret, previousWebhookSecret]
      .filter(secret => typeof secret === 'string' && secret.startsWith('whsec_'));
    if (!webhookSecrets.length) return false;

    const fields = signatureHeader.split(',').map(part => part.trim());
    const timestampField = fields.find(part => part.startsWith('t='));
    const timestamp = timestampField ? timestampField.slice(2) : '';
    if (!/^\d{10,13}$/.test(timestamp)) return false;

    const timestampMs = timestamp.length === 13 ? Number(timestamp) : Number(timestamp) * 1000;
    if (!Number.isFinite(timestampMs) || Math.abs(nowMs - timestampMs) > toleranceSeconds * 1000) return false;

    const signatures = fields
      .filter(part => part.startsWith('v1='))
      .map(part => {
        const value = part.slice(3);
        const separator = value.indexOf(':');
        return separator >= 0 ? value.slice(separator + 1) : value;
      });

    return webhookSecrets.some(secret => {
      const expected = crypto.createHmac('sha512', secret)
        .update(timestamp)
        .update('.')
        .update(rawBody)
        .digest('hex');
      return signatures.some(signature => safeHexEqual(signature, expected));
    });
  }

  // Paystack's X-Paystack-Signature is the legacy scheme. Keep it available
  // for integrations that have not yet enabled a webhook signing secret.
  if (typeof legacySignatureHeader !== 'string' || !legacySignatureHeader.trim()) return false;
  if (typeof apiSecret !== 'string' || !apiSecret.startsWith('sk_')) return false;

  const expectedLegacy = crypto.createHmac('sha512', apiSecret).update(rawBody).digest('hex');
  return safeHexEqual(legacySignatureHeader.trim(), expectedLegacy);
}

module.exports = { verifyPaystackWebhookSignature };
