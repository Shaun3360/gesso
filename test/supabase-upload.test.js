'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { buildSignedTusEndpoint } = require('../lib/supabase-upload');

test('builds the signed TUS endpoint on Supabase direct-storage hostname', () => {
  assert.equal(
    buildSignedTusEndpoint('https://project-ref.supabase.co'),
    'https://project-ref.storage.supabase.co/storage/v1/upload/resumable/sign'
  );
});

test('does not duplicate the direct-storage hostname', () => {
  assert.equal(
    buildSignedTusEndpoint('https://project-ref.storage.supabase.co'),
    'https://project-ref.storage.supabase.co/storage/v1/upload/resumable/sign'
  );
});

test('supports local Supabase URLs without rewriting the hostname', () => {
  assert.equal(
    buildSignedTusEndpoint('http://127.0.0.1:54321'),
    'http://127.0.0.1:54321/storage/v1/upload/resumable/sign'
  );
});

test('rejects malformed or unsupported project URLs', () => {
  assert.throws(() => buildSignedTusEndpoint('not-a-url'), /valid absolute URL/);
  assert.throws(() => buildSignedTusEndpoint('ftp://project-ref.supabase.co'), /HTTP or HTTPS/);
});
