'use strict';

/**
 * Build the Supabase Storage TUS endpoint for a signed upload token.
 *
 * Signed resumable uploads use `/storage/v1/upload/resumable/sign`.
 * The ordinary `/storage/v1/upload/resumable` endpoint is for requests
 * authenticated with a Supabase user access token, not an x-signature token.
 */
function buildSignedTusEndpoint(projectUrl) {
  let parsed;
  try {
    parsed = new URL(projectUrl);
  } catch {
    throw new TypeError('SUPABASE_URL must be a valid absolute URL.');
  }

  if (!['http:', 'https:'].includes(parsed.protocol)) {
    throw new TypeError('SUPABASE_URL must use HTTP or HTTPS.');
  }

  let hostname = parsed.hostname;
  if (hostname.endsWith('.supabase.co') && !hostname.endsWith('.storage.supabase.co')) {
    hostname = hostname.replace(/\.supabase\.co$/i, '.storage.supabase.co');
  }

  return `${parsed.protocol}//${hostname}${parsed.port ? `:${parsed.port}` : ''}/storage/v1/upload/resumable/sign`;
}

module.exports = { buildSignedTusEndpoint };
