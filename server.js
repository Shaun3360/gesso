const express = require('express');
const path = require('path');
const cookieParser = require('cookie-parser');
const crypto = require('crypto');
require('dotenv').config();

const { Resend } = require('resend');
const { createClient } = require('@supabase/supabase-js');
const { Pool } = require('pg');
const { verifyPaystackWebhookSignature } = require('./lib/paystack-webhook');
const { parseTagPricing, calculateTagOrderTotal } = require('./lib/tag-pricing');

const app = express();
const PORT = process.env.PORT || 3000;
const STORAGE_BUCKET = 'artwork-media';
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || '';
const PAYSTACK_WEBHOOK_SECRET = process.env.PAYSTACK_WEBHOOK_SECRET || '';
const PAYSTACK_WEBHOOK_SECRET_PREVIOUS = process.env.PAYSTACK_WEBHOOK_SECRET_PREVIOUS || '';
const SUPPORT_EMAIL = process.env.SUPPORT_EMAIL || '';
const resend = process.env.RESEND_API_KEY ? new Resend(process.env.RESEND_API_KEY) : null;
const supabase = process.env.SUPABASE_URL && process.env.SUPABASE_KEY
  ? createClient(process.env.SUPABASE_URL, process.env.SUPABASE_KEY)
  : null;

const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  ssl: process.env.DATABASE_URL ? { rejectUnauthorized: false } : false
});

app.set('trust proxy', 1);
app.disable('x-powered-by');
app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
  if (process.env.NODE_ENV === 'production' || process.env.RENDER) {
    res.setHeader('Strict-Transport-Security', 'max-age=31536000');
  }
  next();
});
app.use(express.json({
  limit: '1mb',
  verify: (req, res, buffer) => { req.rawBody = Buffer.from(buffer); }
}));
app.use(cookieParser());

async function query(text, params = []) {
  return pool.query(text, params);
}

function sha256(value) {
  return crypto.createHash('sha256').update(String(value)).digest('hex');
}

function secureCookieOptions(maxAge) {
  return {
    httpOnly: true,
    secure: process.env.NODE_ENV === 'production' || Boolean(process.env.RENDER),
    sameSite: 'lax',
    path: '/',
    maxAge
  };
}

function appUrl(req) {
  if (process.env.APP_URL) return process.env.APP_URL.replace(/\/$/, '');
  if (process.env.RENDER_EXTERNAL_URL) return process.env.RENDER_EXTERNAL_URL.replace(/\/$/, '');
  return `${req.protocol}://${req.get('host')}`;
}

function isValidEmail(email) {
  return typeof email === 'string' && email.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);
}

const ADMIN_SESSION_MAX_AGE_MS = 24 * 60 * 60 * 1000;

function createAdminSessionCookie() {
  if (!ADMIN_PASSWORD) return '';
  const issuedAt = Date.now().toString();
  const signature = crypto.createHmac('sha256', ADMIN_PASSWORD)
    .update(`gesso-admin-session:${issuedAt}`)
    .digest('hex');
  return `${issuedAt}.${signature}`;
}

function isValidAdminSessionCookie(value) {
  if (!ADMIN_PASSWORD || typeof value !== 'string') return false;
  const separator = value.indexOf('.');
  if (separator <= 0) return false;
  const issuedAt = Number(value.slice(0, separator));
  const suppliedSignature = value.slice(separator + 1);
  const now = Date.now();
  if (!Number.isSafeInteger(issuedAt) || issuedAt > now + 60_000 || now - issuedAt > ADMIN_SESSION_MAX_AGE_MS) return false;
  if (!/^[a-f0-9]{64}$/i.test(suppliedSignature)) return false;
  const expectedSignature = crypto.createHmac('sha256', ADMIN_PASSWORD)
    .update(`gesso-admin-session:${issuedAt}`)
    .digest('hex');
  const supplied = Buffer.from(suppliedSignature, 'hex');
  const expected = Buffer.from(expectedSignature, 'hex');
  return supplied.length === expected.length && crypto.timingSafeEqual(supplied, expected);
}


async function initDB() {
  if (!process.env.DATABASE_URL) {
    console.warn('DATABASE_URL is not configured. The site can serve static pages, but database-backed features will not work.');
    return;
  }

  await pool.query(`
    CREATE TABLE IF NOT EXISTS artists (
      id VARCHAR(50) PRIMARY KEY,
      email VARCHAR(255) UNIQUE NOT NULL,
      name VARCHAR(255),
      bio TEXT,
      profile_image_url TEXT
    );

    CREATE TABLE IF NOT EXISTS works (
      id VARCHAR(50) PRIMARY KEY,
      artist_id VARCHAR(50) REFERENCES artists(id) ON DELETE CASCADE,
      title VARCHAR(255),
      medium VARCHAR(255),
      price INTEGER,
      unlocks INTEGER DEFAULT 0,
      earnings INTEGER DEFAULT 0,
      color VARCHAR(255),
      audio_url TEXT,
      sketch_urls TEXT[],
      sketch_captions JSONB NOT NULL DEFAULT '[]'::jsonb,
      mood_audio_url TEXT,
      video_url TEXT,
      cover_image_url TEXT,
      archived_at TIMESTAMPTZ
    );

    CREATE TABLE IF NOT EXISTS collectors (
      email VARCHAR(255) PRIMARY KEY,
      unlocked_ids TEXT[] NOT NULL DEFAULT '{}',
      favourite_ids TEXT[] NOT NULL DEFAULT '{}',
      notes JSONB NOT NULL DEFAULT '{}'::jsonb,
      trail_memories JSONB NOT NULL DEFAULT '{}'::jsonb
    );
    ALTER TABLE works ADD COLUMN IF NOT EXISTS sketch_captions JSONB NOT NULL DEFAULT '[]'::jsonb;
    ALTER TABLE works ADD COLUMN IF NOT EXISTS archived_at TIMESTAMPTZ;
    DO $$
    DECLARE
      existing_type TEXT;
      existing_default TEXT;
      existing_nullable TEXT;
    BEGIN
      SELECT udt_name, column_default, is_nullable
      INTO existing_type, existing_default, existing_nullable
      FROM information_schema.columns
      WHERE table_schema = current_schema()
        AND table_name = 'works'
        AND column_name = 'sketch_captions';

      IF existing_type IS NOT NULL AND existing_type <> 'jsonb' THEN
        ALTER TABLE works ALTER COLUMN sketch_captions DROP DEFAULT;
        IF LEFT(existing_type, 1) = '_' THEN
          ALTER TABLE works ALTER COLUMN sketch_captions TYPE JSONB
          USING to_jsonb(sketch_captions);
        ELSIF existing_type = 'json' THEN
          ALTER TABLE works ALTER COLUMN sketch_captions TYPE JSONB
          USING sketch_captions::jsonb;
        ELSE
          ALTER TABLE works ALTER COLUMN sketch_captions TYPE JSONB
          USING CASE
            WHEN sketch_captions IS NULL OR btrim(sketch_captions::text) = '' THEN '[]'::jsonb
            ELSE jsonb_build_array(sketch_captions::text)
          END;
        END IF;
        existing_default := NULL;
      END IF;

      IF existing_nullable = 'YES' THEN
        UPDATE works SET sketch_captions = '[]'::jsonb WHERE sketch_captions IS NULL;
        ALTER TABLE works ALTER COLUMN sketch_captions SET NOT NULL;
      END IF;
      IF existing_default IS NULL OR POSITION('[]' IN existing_default) = 0 THEN
        ALTER TABLE works ALTER COLUMN sketch_captions SET DEFAULT '[]'::jsonb;
      END IF;
    END $$;
    ALTER TABLE collectors ADD COLUMN IF NOT EXISTS favourite_ids TEXT[] NOT NULL DEFAULT '{}';
    ALTER TABLE collectors ADD COLUMN IF NOT EXISTS notes JSONB NOT NULL DEFAULT '{}'::jsonb;
    ALTER TABLE collectors ADD COLUMN IF NOT EXISTS trail_memories JSONB NOT NULL DEFAULT '{}'::jsonb;

    CREATE TABLE IF NOT EXISTS artist_login_tokens (
      token_hash CHAR(64) PRIMARY KEY,
      email VARCHAR(255) NOT NULL,
      expires_at TIMESTAMPTZ NOT NULL,
      created_at TIMESTAMPTZ DEFAULT NOW()
    );

    CREATE TABLE IF NOT EXISTS artist_sessions (
      token_hash CHAR(64) PRIMARY KEY,
      artist_id VARCHAR(50) NOT NULL REFERENCES artists(id) ON DELETE CASCADE,
      expires_at TIMESTAMPTZ NOT NULL,
      created_at TIMESTAMPTZ DEFAULT NOW()
    );

    CREATE TABLE IF NOT EXISTS gesso_payments (
      reference VARCHAR(100) PRIMARY KEY,
      work_id VARCHAR(50) NOT NULL REFERENCES works(id) ON DELETE CASCADE,
      artist_id VARCHAR(50) NOT NULL REFERENCES artists(id) ON DELETE CASCADE,
      buyer_email VARCHAR(255) NOT NULL,
      price_usd NUMERIC(12,2) NOT NULL,
      usd_zar_rate NUMERIC(18,8) NOT NULL,
      rate_date DATE NOT NULL,
      amount_zar_cents INTEGER NOT NULL,
      processor_fee_zar_cents INTEGER,
      status VARCHAR(20) NOT NULL DEFAULT 'pending',
      created_at TIMESTAMPTZ DEFAULT NOW(),
      paid_at TIMESTAMPTZ
    );

    CREATE TABLE IF NOT EXISTS collector_access (
      token_hash CHAR(64) PRIMARY KEY,
      work_id VARCHAR(50) NOT NULL REFERENCES works(id) ON DELETE CASCADE,
      payment_reference VARCHAR(100) NOT NULL REFERENCES gesso_payments(reference) ON DELETE CASCADE,
      expires_at TIMESTAMPTZ NOT NULL,
      created_at TIMESTAMPTZ DEFAULT NOW()
    );

    CREATE TABLE IF NOT EXISTS collector_sessions (
      token_hash CHAR(64) PRIMARY KEY,
      email VARCHAR(255) NOT NULL REFERENCES collectors(email) ON DELETE CASCADE,
      expires_at TIMESTAMPTZ NOT NULL,
      created_at TIMESTAMPTZ DEFAULT NOW()
    );

    CREATE TABLE IF NOT EXISTS collector_magic_links (
      token_hash CHAR(64) PRIMARY KEY,
      email VARCHAR(255) NOT NULL REFERENCES collectors(email) ON DELETE CASCADE,
      expires_at TIMESTAMPTZ NOT NULL,
      created_at TIMESTAMPTZ DEFAULT NOW()
    );

    CREATE TABLE IF NOT EXISTS artist_media_uploads (
      path TEXT PRIMARY KEY,
      artist_id VARCHAR(50) NOT NULL REFERENCES artists(id) ON DELETE CASCADE,
      field VARCHAR(30) NOT NULL,
      content_type VARCHAR(120) NOT NULL,
      declared_size BIGINT NOT NULL,
      expires_at TIMESTAMPTZ NOT NULL,
      consumed_at TIMESTAMPTZ,
      created_at TIMESTAMPTZ DEFAULT NOW()
    );

    CREATE TABLE IF NOT EXISTS gesso_tag_orders (
      id VARCHAR(100) PRIMARY KEY,
      payment_reference VARCHAR(100) UNIQUE NOT NULL,
      artist_id VARCHAR(50) NOT NULL REFERENCES artists(id) ON DELETE RESTRICT,
      work_id VARCHAR(50) NOT NULL REFERENCES works(id) ON DELETE RESTRICT,
      work_title VARCHAR(255) NOT NULL,
      quantity INTEGER NOT NULL CHECK (quantity BETWEEN 1 AND 50),
      unit_price_zar_cents INTEGER NOT NULL CHECK (unit_price_zar_cents > 0),
      delivery_zar_cents INTEGER NOT NULL DEFAULT 0 CHECK (delivery_zar_cents >= 0),
      amount_zar_cents INTEGER NOT NULL CHECK (amount_zar_cents > 0),
      processor_fee_zar_cents INTEGER,
      artist_email VARCHAR(255) NOT NULL,
      recipient_name VARCHAR(160) NOT NULL,
      phone VARCHAR(40) NOT NULL,
      address_line1 VARCHAR(200) NOT NULL,
      address_line2 VARCHAR(200),
      suburb VARCHAR(120),
      city VARCHAR(120) NOT NULL,
      province VARCHAR(120) NOT NULL,
      postal_code VARCHAR(20) NOT NULL,
      delivery_notes VARCHAR(500),
      status VARCHAR(24) NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','failed','paid','preparing','dispatched','delivered','cancelled','refunded')),
      tracking_number VARCHAR(120),
      courier_note VARCHAR(160),
      created_at TIMESTAMPTZ DEFAULT NOW(),
      paid_at TIMESTAMPTZ,
      dispatched_at TIMESTAMPTZ,
      delivered_at TIMESTAMPTZ,
      updated_at TIMESTAMPTZ DEFAULT NOW()
    );

    CREATE TABLE IF NOT EXISTS content_reports (
      id BIGSERIAL PRIMARY KEY,
      work_id VARCHAR(50) NOT NULL REFERENCES works(id) ON DELETE RESTRICT,
      reason VARCHAR(80) NOT NULL,
      details VARCHAR(1000),
      reporter_email VARCHAR(254),
      status VARCHAR(20) NOT NULL DEFAULT 'open' CHECK (status IN ('open','reviewing','resolved','dismissed')),
      created_at TIMESTAMPTZ DEFAULT NOW(),
      reviewed_at TIMESTAMPTZ
    );

    CREATE TABLE IF NOT EXISTS support_messages (
      id BIGSERIAL PRIMARY KEY,
      email VARCHAR(254) NOT NULL,
      topic VARCHAR(80) NOT NULL,
      message VARCHAR(3000) NOT NULL,
      reference VARCHAR(120),
      status VARCHAR(20) NOT NULL DEFAULT 'open' CHECK (status IN ('open','in_progress','resolved')),
      created_at TIMESTAMPTZ DEFAULT NOW(),
      resolved_at TIMESTAMPTZ
    );

    CREATE INDEX IF NOT EXISTS idx_tag_orders_artist_created ON gesso_tag_orders (artist_id, created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_tag_orders_status_created ON gesso_tag_orders (status, created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_content_reports_status_created ON content_reports (status, created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_support_messages_status_created ON support_messages (status, created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_artist_media_pending ON artist_media_uploads (artist_id, expires_at) WHERE consumed_at IS NULL;
    CREATE INDEX IF NOT EXISTS idx_works_active_id ON works (id DESC) WHERE archived_at IS NULL;
    CREATE INDEX IF NOT EXISTS idx_payments_work_status ON gesso_payments (work_id, status);
    CREATE INDEX IF NOT EXISTS idx_payments_artist_status ON gesso_payments (artist_id, status);
    CREATE INDEX IF NOT EXISTS idx_payments_paid_at ON gesso_payments (paid_at DESC) WHERE status = 'paid';
    CREATE INDEX IF NOT EXISTS idx_collector_access_work_expiry ON collector_access (work_id, expires_at);
  `);

  console.log('PostgreSQL tables and Gesso migrations are ready.');
}

// Media objects are stored privately in Supabase. Artist uploads use short-lived signed TUS
// URLs so large videos go directly from the browser to storage rather than through Render RAM.
const MEDIA_LIMITS = Object.freeze({
  coverImage: 12 * 1024 * 1024,
  profileImage: 12 * 1024 * 1024,
  sketches: 12 * 1024 * 1024,
  audio: 20 * 1024 * 1024,
  moodAudio: 20 * 1024 * 1024,
  video: 100 * 1024 * 1024
});
const MEDIA_TYPES = Object.freeze({
  coverImage: ['image/jpeg', 'image/png', 'image/webp', 'image/avif'],
  profileImage: ['image/jpeg', 'image/png', 'image/webp', 'image/avif'],
  sketches: ['image/jpeg', 'image/png', 'image/webp', 'image/avif'],
  audio: ['audio/mpeg', 'audio/mp4', 'audio/aac', 'audio/wav', 'audio/x-wav', 'audio/ogg', 'audio/webm'],
  moodAudio: ['audio/mpeg', 'audio/mp4', 'audio/aac', 'audio/wav', 'audio/x-wav', 'audio/ogg', 'audio/webm'],
  video: ['video/mp4', 'video/webm', 'video/quicktime']
});
const MIME_EXTENSIONS = Object.freeze({
  'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'image/avif': 'avif',
  'audio/mpeg': 'mp3', 'audio/mp4': 'm4a', 'audio/aac': 'aac', 'audio/wav': 'wav',
  'audio/x-wav': 'wav', 'audio/ogg': 'ogg', 'audio/webm': 'webm',
  'video/mp4': 'mp4', 'video/webm': 'webm', 'video/quicktime': 'mov'
});

function isArtistMediaPath(artistId, field, value) {
  if (typeof value !== 'string' || value.length > 500 || value.includes('..')) return false;
  return value.startsWith(`${artistId}/${field}/`) && /^[a-zA-Z0-9_./-]+$/.test(value);
}

async function consumeArtistMediaPath(artistId, field, value) {
  if (!isArtistMediaPath(artistId, field, value)) return false;
  const result = await query(
    `UPDATE artist_media_uploads SET consumed_at = NOW()
     WHERE path = $1 AND artist_id = $2 AND field = $3
       AND consumed_at IS NULL AND expires_at > NOW()
     RETURNING path`,
    [value, artistId, field]
  );
  return result.rowCount === 1;
}

function configuredTagPricing() {
  return parseTagPricing(process.env.TAG_LABEL_UNIT_PRICE_ZAR, process.env.TAG_LABEL_DELIVERY_ZAR);
}

function makeRateLimiter({ windowMs, max, message }) {
  const attempts = new Map();
  return (req, res, next) => {
    const rateKey = req.path.split('/').slice(0, 3).join('/');
    const key = `${req.ip || 'unknown'}:${rateKey}`;
    const now = Date.now();
    let entry = attempts.get(key);
    if (!entry || now - entry.startedAt >= windowMs) {
      entry = { startedAt: now, count: 0 };
      attempts.set(key, entry);
    }
    entry.count += 1;
    if (attempts.size > 5000) {
      for (const [storedKey, value] of attempts) {
        if (now - value.startedAt >= windowMs) attempts.delete(storedKey);
      }
    }
    if (entry.count > max) return res.status(429).json({ error: message });
    next();
  };
}

const artistLoginLimiter = makeRateLimiter({ windowMs: 15 * 60 * 1000, max: 5, message: 'Too many sign-in attempts. Please try again in a little while.' });
const adminLoginLimiter = makeRateLimiter({ windowMs: 15 * 60 * 1000, max: 5, message: 'Too many attempts. Please try again in a little while.' });
const checkoutLimiter = makeRateLimiter({ windowMs: 10 * 60 * 1000, max: 12, message: 'Too many checkout attempts. Please try again in a little while.' });
const collectionSaveLimiter = makeRateLimiter({ windowMs: 15 * 60 * 1000, max: 5, message: 'Too many collection-save attempts. Please try again in a little while.' });
const collectorPreferencesLimiter = makeRateLimiter({ windowMs: 60 * 1000, max: 30, message: 'Too many collection updates. Please try again in a moment.' });
const contentReportLimiter = makeRateLimiter({ windowMs: 60 * 60 * 1000, max: 5, message: 'Too many reports from this connection. Please try again later.' });
const supportMessageLimiter = makeRateLimiter({ windowMs: 60 * 60 * 1000, max: 5, message: 'Too many support requests. Please try again later.' });

function storagePathFromValue(value) {
  if (!value || typeof value !== 'string') return null;
  if (!/^https?:\/\//i.test(value)) return value.replace(/^\/+/, '');

  try {
    const parsed = new URL(value);
    const markers = [
      `/object/public/${STORAGE_BUCKET}/`,
      `/object/sign/${STORAGE_BUCKET}/`,
      `/object/authenticated/${STORAGE_BUCKET}/`
    ];
    for (const marker of markers) {
      const index = parsed.pathname.indexOf(marker);
      if (index >= 0) return decodeURIComponent(parsed.pathname.slice(index + marker.length));
    }
  } catch (_) {
    return null;
  }
  return null;
}

async function signedMediaUrl(value, expiresIn = 60 * 60) {
  if (!value) return null;
  const objectPath = storagePathFromValue(value);
  if (!supabase || !objectPath) {
    console.error('Private media path is invalid or Supabase storage is unavailable.');
    return null;
  }
  const { data, error } = await supabase.storage.from(STORAGE_BUCKET).createSignedUrl(objectPath, expiresIn);
  if (error || !data?.signedUrl) {
    console.error('Could not create a signed media URL:', error?.message || 'No signed URL returned.');
    return null;
  }
  return data.signedUrl;
}


async function toPublicWork(work) {
  return {
    id: work.id,
    artistId: work.artist_id,
    artist: work.artist_name || work.artist || 'Independent artist',
    title: work.title,
    medium: work.medium,
    price: Number(work.price) || 3,
    unlocks: Number(work.paid_unlocks ?? work.unlocks) || 0,
    color: work.color,
    coverImageUrl: await signedMediaUrl(work.cover_image_url),
    hasAudio: Boolean(work.audio_url),
    sketchCount: Array.isArray(work.sketch_urls) ? work.sketch_urls.length : 0,
    hasMoodAudio: Boolean(work.mood_audio_url),
    hasVideo: Boolean(work.video_url),
    archivedAt: work.archived_at || null
  };
}

function normalizeSketchCaptions(value) {
  let parsed = value;
  if (typeof parsed === 'string') {
    try { parsed = JSON.parse(parsed); }
    catch (_) { parsed = parsed.trim() ? [parsed.trim()] : []; }
  }
  if (!Array.isArray(parsed)) return [];
  if (parsed.length === 1 && typeof parsed[0] === 'string') {
    try {
      const nested = JSON.parse(parsed[0]);
      if (Array.isArray(nested)) parsed = nested;
    } catch (_) {}
  }
  return parsed.slice(0, 3).map(value => String(value || '').trim().slice(0, 280));
}

async function toPrivateWork(work) {
  const sketchCaptions = normalizeSketchCaptions(work.sketch_captions);
  const sketchUrls = Array.isArray(work.sketch_urls) ? work.sketch_urls : [];
  const [coverImageUrl, audioUrl, sketchMedia, moodAudioUrl, videoUrl] = await Promise.all([
    signedMediaUrl(work.cover_image_url),
    signedMediaUrl(work.audio_url),
    Promise.all(sketchUrls.map(async (url, index) => ({
      url: await signedMediaUrl(url),
      caption: sketchCaptions[index] || ''
    }))),
    signedMediaUrl(work.mood_audio_url),
    signedMediaUrl(work.video_url)
  ]);
  const visibleSketches = sketchMedia.filter(item => item.url);

  return {
    id: work.id,
    artistId: work.artist_id,
    artist: work.artist_name || work.artist || 'Independent artist',
    title: work.title,
    medium: work.medium,
    price: Number(work.price) || 3,
    unlocks: Number(work.unlocks) || 0,
    color: work.color,
    coverImageUrl,
    audioUrl,
    sketchUrls: visibleSketches.map(item => item.url),
    sketchCaptions: visibleSketches.map(item => item.caption),
    moodAudioUrl,
    videoUrl,
    archivedAt: work.archived_at || null
  };
}

async function loadArtistSession(req) {
  const token = req.cookies.artist_session;
  if (!token) return null;
  const session = await query(
    `SELECT a.* FROM artist_sessions s JOIN artists a ON a.id = s.artist_id
     WHERE s.token_hash = $1 AND s.expires_at > NOW() LIMIT 1`,
    [sha256(token)]
  );
  return session.rows[0] || null;
}

function requireAuth(req, res, next) {
  res.set('Cache-Control', 'no-store');
  loadArtistSession(req).then(artist => {
    if (!artist) {
      res.clearCookie('artist_session', { path: '/' });
      return res.redirect('/login.html');
    }
    req.artist = artist;
    next();
  }).catch(error => {
    console.error('Artist session lookup failed:', error.message);
    res.redirect('/login.html');
  });
}

function requireApiAuth(req, res, next) {
  res.set('Cache-Control', 'no-store');
  loadArtistSession(req).then(artist => {
    if (!artist) return res.status(401).json({ error: 'Please sign in to your artist space.' });
    req.artist = artist;
    next();
  }).catch(error => {
    console.error('Artist session lookup failed:', error.message);
    res.status(500).json({ error: 'Could not verify your session.' });
  });
}

app.post('/api/media-upload/sign', requireApiAuth, async (req, res) => {
  const field = String(req.body?.field || '');
  const contentType = String(req.body?.contentType || '').toLowerCase();
  const size = Number(req.body?.size);
  const limit = MEDIA_LIMITS[field];
  if (!limit || !MEDIA_TYPES[field]?.includes(contentType)) {
    return res.status(415).json({ error: 'This file type is not supported for that artwork field.' });
  }
  if (!Number.isSafeInteger(size) || size <= 0 || size > limit) {
    return res.status(413).json({ error: `This file is too large. The limit for ${field === 'video' ? 'videos' : 'this file'} is ${Math.round(limit / (1024 * 1024))} MB.` });
  }
  if (!supabase || !process.env.SUPABASE_URL) return res.status(503).json({ error: 'Secure media storage is not configured.' });
  try {
    const extension = MIME_EXTENSIONS[contentType] || 'bin';
    const objectPath = `${req.artist.id}/${field}/${Date.now()}-${crypto.randomBytes(12).toString('hex')}.${extension}`;
    const { data, error } = await supabase.storage.from(STORAGE_BUCKET).createSignedUploadUrl(objectPath, { upsert: false });
    if (error || !data?.token) throw error || new Error('Supabase did not return an upload token.');
    await query(
      `INSERT INTO artist_media_uploads (path, artist_id, field, content_type, declared_size, expires_at)
       VALUES ($1, $2, $3, $4, $5, NOW() + INTERVAL '2 hours')`,
      [objectPath, req.artist.id, field, contentType, size]
    );
    const projectUrl = new URL(process.env.SUPABASE_URL);
    const endpointHost = projectUrl.hostname.replace('.supabase.co', '.storage.supabase.co');
    const endpoint = `${projectUrl.protocol}//${endpointHost}/storage/v1/upload/resumable`;
    res.set('Cache-Control', 'no-store').json({ path: objectPath, token: data.token, endpoint, bucket: STORAGE_BUCKET });
  } catch (error) {
    console.error('Could not prepare media upload:', error.message);
    res.status(500).json({ error: 'Secure upload could not be prepared. Please try again.' });
  }
});

function requireAdmin(req, res, next) {
  res.set('Cache-Control', 'no-store');
  const valid = isValidAdminSessionCookie(req.cookies.admin_logged_in);
  if (valid) return next();
  return res.redirect('/admin-login.html');
}

function requireAdminApi(req, res, next) {
  res.set('Cache-Control', 'no-store');
  const valid = isValidAdminSessionCookie(req.cookies.admin_logged_in);
  if (valid) return next();
  return res.status(401).json({ error: 'Admin sign-in required.' });
}

async function getUsdZarRate() {
  const now = Date.now();
  if (getUsdZarRate.cache && now - getUsdZarRate.cache.fetchedAt < 60 * 60 * 1000) {
    return getUsdZarRate.cache;
  }

  const response = await fetch('https://api.frankfurter.dev/v1/latest?base=USD&symbols=ZAR', {
    headers: { Accept: 'application/json' },
    signal: AbortSignal.timeout(12_000)
  });
  if (!response.ok) throw new Error(`Exchange-rate service returned ${response.status}`);
  const data = await response.json();
  const rate = Number(data?.rates?.ZAR);
  if (!Number.isFinite(rate) || rate <= 0 || !data?.date) throw new Error('Exchange-rate response was incomplete.');

  const quote = { rate, rateDate: data.date, fetchedAt: now };
  getUsdZarRate.cache = quote;
  return quote;
}

async function hasCollectorAccess(req, workId) {
  const directToken = req.cookies[`gesso_art_${workId}`];
  if (directToken) {
    const direct = await query(
      `SELECT 1
       FROM collector_access ca
       JOIN gesso_payments p ON p.reference = ca.payment_reference
       WHERE ca.token_hash = $1 AND ca.work_id = $2 AND ca.expires_at > NOW()
         AND p.status = 'paid'
       LIMIT 1`,
      [sha256(directToken), String(workId)]
    );
    if (direct.rows.length) return true;
  }

  const collectorToken = req.cookies.gesso_collector_session;
  if (collectorToken) {
    const session = await query(
      `SELECT c.unlocked_ids FROM collector_sessions s
       JOIN collectors c ON c.email = s.email
       WHERE s.token_hash = $1 AND s.expires_at > NOW() LIMIT 1`,
      [sha256(collectorToken)]
    );
    if (session.rows.length && (session.rows[0].unlocked_ids || []).map(String).includes(String(workId))) return true;
  }
  return false;
}

// Artist sign-in: a verified, expiring email link rather than an email-only session.
app.post('/api/login', artistLoginLimiter, async (req, res) => {
  const email = typeof req.body.email === 'string' ? req.body.email.trim().toLowerCase() : '';
  if (!isValidEmail(email)) return res.status(400).json({ error: 'Enter a valid email address.' });

  try {
    let artistResult = await query('SELECT * FROM artists WHERE email = $1', [email]);
    if (!artistResult.rows.length) {
      const newId = `artist_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`;
      await query(
        'INSERT INTO artists (id, email, name, bio) VALUES ($1, $2, $3, $4)',
        [newId, email, email.split('@')[0], 'An independent artist on Gesso.']
      );
    }

    const token = crypto.randomBytes(32).toString('hex');
    await query(
      'INSERT INTO artist_login_tokens (token_hash, email, expires_at) VALUES ($1, $2, NOW() + INTERVAL \'20 minutes\')',
      [sha256(token), email]
    );
    const link = `${appUrl(req)}/confirm-link.html?type=artist&token=${encodeURIComponent(token)}`;

    if (resend) {
      await resend.emails.send({
        from: process.env.RESEND_FROM_EMAIL || 'Gesso <onboarding@resend.dev>',
        to: email,
        subject: 'Your sign-in link for Gesso',
        html: `<div style="font-family:Arial,sans-serif;line-height:1.6;color:#26241f"><h1 style="font-family:Georgia,serif;font-weight:400">Your studio is waiting.</h1><p>Use this private link to sign in to Gesso. It expires in 20 minutes.</p><p><a href="${link}" style="display:inline-block;padding:13px 22px;background:#26241f;color:#fff;border-radius:30px;text-decoration:none">Open my studio</a></p><p style="color:#777">If you didn't request this link, you can ignore this email.</p></div>`
      });
      return res.json({ success: true, message: 'Check your inbox. Your private sign-in link is on its way.' });
    }

    if (process.env.NODE_ENV !== 'production') {
      console.log(`\nGESSO ARTIST SIGN-IN LINK FOR ${email}\n${link}\n`);
      return res.json({
        success: true,
        message: 'Email delivery is not configured. In local development, the sign-in link is in the server console.',
        developmentLink: link
      });
    }

    return res.status(503).json({ error: 'Artist sign-in email is not configured yet.' });
  } catch (error) {
    console.error('Could not send artist sign-in link:', error.message);
    return res.status(500).json({ error: 'We could not send your sign-in link. Please try again.' });
  }
});

app.get('/api/auth/verify', (req, res) => {
  const token = typeof req.query.token === 'string' ? req.query.token : '';
  return res.redirect(`/confirm-link.html?type=artist&token=${encodeURIComponent(token)}`);
});

app.post('/api/auth/verify', async (req, res) => {
  const token = typeof req.body?.token === 'string' ? req.body.token : '';
  if (!/^[a-f0-9]{64}$/i.test(token)) return res.status(400).json({ error: 'This sign-in link is invalid.' });
  try {
    const consumed = await query(
      'DELETE FROM artist_login_tokens WHERE token_hash = $1 AND expires_at > NOW() RETURNING email',
      [sha256(token)]
    );
    if (!consumed.rows.length) return res.status(410).json({ error: 'This sign-in link has expired or has already been used. Request a fresh one.' });
    const artistResult = await query('SELECT id FROM artists WHERE email = $1', [consumed.rows[0].email]);
    if (!artistResult.rows.length) return res.status(404).json({ error: 'We could not find the artist studio for this link.' });
    const sessionToken = crypto.randomBytes(32).toString('hex');
    await query(
      `INSERT INTO artist_sessions (token_hash, artist_id, expires_at) VALUES ($1, $2, NOW() + INTERVAL '30 days')`,
      [sha256(sessionToken), artistResult.rows[0].id]
    );
    res.cookie('artist_session', sessionToken, secureCookieOptions(30 * 24 * 60 * 60 * 1000));
    res.set('Cache-Control', 'no-store').json({ success: true, redirect: '/dashboard.html' });
  } catch (error) {
    console.error('Artist sign-in verification failed:', error.message);
    res.status(500).json({ error: 'We could not complete your sign-in. Please try again.' });
  }
});

app.post('/api/logout', async (req, res) => {
  const token = req.cookies.artist_session;
  if (token) {
    try { await query('DELETE FROM artist_sessions WHERE token_hash = $1', [sha256(token)]); } catch (_) {}
  }
  res.clearCookie('artist_session', { path: '/' });
  res.json({ success: true });
});

app.post('/api/admin-login', adminLoginLimiter, (req, res) => {
  if (!ADMIN_PASSWORD) return res.status(503).json({ error: 'Set ADMIN_PASSWORD in the server environment first.' });
  const supplied = Buffer.from(String(req.body.password || ''), 'utf8');
  const expected = Buffer.from(ADMIN_PASSWORD, 'utf8');
  const matches = supplied.length === expected.length && crypto.timingSafeEqual(supplied, expected);
  if (matches) {
    res.cookie('admin_logged_in', createAdminSessionCookie(), secureCookieOptions(ADMIN_SESSION_MAX_AGE_MS));
    return res.json({ success: true });
  }
  return res.status(401).json({ error: 'Incorrect password.' });
});

app.post('/api/admin-logout', requireAdminApi, (req, res) => {
  res.clearCookie('admin_logged_in', { path: '/' });
  res.set('Cache-Control', 'no-store').json({ success: true });
});

app.get('/dashboard.html', requireAuth, (req, res) => res.sendFile(path.join(__dirname, 'public', 'dashboard.html')));
app.get('/store.html', requireAuth, (req, res) => res.sendFile(path.join(__dirname, 'public', 'store.html')));
app.get('/label-orders.html', requireAuth, (req, res) => res.sendFile(path.join(__dirname, 'public', 'label-orders.html')));
app.get('/label-print.html', requireAuth, (req, res) => res.sendFile(path.join(__dirname, 'public', 'label-print.html')));
app.get('/admin-tag-orders.html', requireAdmin, (req, res) => res.sendFile(path.join(__dirname, 'public', 'admin-tag-orders.html')));
app.get('/admin-support.html', requireAdmin, (req, res) => res.sendFile(path.join(__dirname, 'public', 'admin-support.html')));
app.get('/admin-dashboard.html', requireAdmin, (req, res) => res.sendFile(path.join(__dirname, 'public', 'admin-dashboard.html')));
app.get('/', (req, res) => {
  // Keep previously printed artwork links working: older versions used /?id=... .
  if (typeof req.query.id === 'string' && req.query.id.trim()) {
    return res.redirect(`/index.html?id=${encodeURIComponent(req.query.id.trim())}`);
  }
  return res.sendFile(path.join(__dirname, 'public', 'landing.html'));
});

app.get('/healthz', async (req, res) => {
  try {
    await query('SELECT 1');
    res.set('Cache-Control', 'no-store').json({ status: 'ok' });
  } catch (error) {
    console.error('Health check database query failed:', error.message);
    res.set('Cache-Control', 'no-store').status(503).json({ status: 'unavailable' });
  }
});

app.use(express.static(path.join(__dirname, 'public')));

// Public artwork metadata. Exclusive media URLs are never included in this response.
app.get('/api/works', async (req, res) => {
  try {
    const result = await query(
      `SELECT w.*, a.name AS artist_name,
         COALESCE(COUNT(p.reference) FILTER (WHERE p.status = 'paid'), 0)::INTEGER AS paid_unlocks
       FROM works w
       LEFT JOIN artists a ON a.id = w.artist_id
       LEFT JOIN gesso_payments p ON p.work_id = w.id
       WHERE w.archived_at IS NULL
       GROUP BY w.id, a.name
       ORDER BY w.id DESC`
    );
    const works = await Promise.all(result.rows.map(toPublicWork));
    res.set('Cache-Control', 'no-store');
    res.json(works);
  } catch (error) {
    console.error('Could not load public works:', error.message);
    res.status(500).json({ error: 'Artwork could not be loaded.' });
  }
});

// A full artwork payload is only available after a verified payment or verified collection link.
app.get('/api/works/:id/label-data', requireApiAuth, async (req, res) => {
  try {
    const result = await query(
      `SELECT w.id, w.title, w.archived_at, a.name AS artist_name
       FROM works w JOIN artists a ON a.id = w.artist_id
       WHERE w.id = $1 AND w.artist_id = $2 LIMIT 1`,
      [req.params.id, req.artist.id]
    );
    if (!result.rows.length) return res.status(404).json({ error: 'Artwork not found.' });
    const work = result.rows[0];
    const base = appUrl(req);
    res.set('Cache-Control', 'no-store').json({
      id: work.id,
      title: work.title || 'Untitled artwork',
      artist: work.artist_name || 'Independent artist',
      archived: Boolean(work.archived_at),
      url: `${base}/index.html?id=${encodeURIComponent(work.id)}`,
      printableUrl: `${base}/label-print.html?id=${encodeURIComponent(work.id)}`
    });
  } catch (error) {
    console.error('Could not load artwork label data:', error.message);
    res.status(500).json({ error: 'The artwork QR could not be prepared.' });
  }
});

app.get('/api/works/:id', async (req, res) => {
  res.set('Cache-Control', 'no-store');
  try {
    if (!(await hasCollectorAccess(req, req.params.id))) {
      return res.status(401).json({ error: 'Unlock this artwork to step inside.' });
    }
    const result = await query(
      `SELECT w.*, a.name AS artist_name
       FROM works w LEFT JOIN artists a ON a.id = w.artist_id
       WHERE w.id = $1 LIMIT 1`,
      [req.params.id]
    );
    if (!result.rows.length) return res.status(404).json({ error: 'Artwork not found.' });
    res.set('Cache-Control', 'no-store');
    res.json(await toPrivateWork(result.rows[0]));
  } catch (error) {
    console.error('Could not load private artwork:', error.message);
    res.status(500).json({ error: 'The private layer could not be opened.' });
  }
});

// Archived works stay available in a collector's private collection when that collector has verified access.
app.post('/api/collector/works', collectorPreferencesLimiter, async (req, res) => {
  res.set('Cache-Control', 'no-store');
  const requestedIds = Array.isArray(req.body?.ids)
    ? [...new Set(req.body.ids.filter(id => typeof id === 'string' && /^[a-zA-Z0-9_-]{1,50}$/.test(id)))].slice(0, 100)
    : [];
  if (!requestedIds.length) return res.json([]);

  const directAccess = requestedIds
    .map(workId => {
      const token = req.cookies?.[`gesso_art_${workId}`];
      return token ? { workId, tokenHash: sha256(token) } : null;
    })
    .filter(Boolean);
  const directWorkIds = directAccess.map(item => item.workId);
  const directTokenHashes = directAccess.map(item => item.tokenHash);
  const collectorToken = req.cookies?.gesso_collector_session;
  const collectorTokenHash = collectorToken ? sha256(collectorToken) : null;

  try {
    const result = await query(
      `SELECT w.*, a.name AS artist_name,
         COALESCE(COUNT(p.reference) FILTER (WHERE p.status = 'paid'), 0)::INTEGER AS paid_unlocks
       FROM works w
       LEFT JOIN artists a ON a.id = w.artist_id
       LEFT JOIN gesso_payments p ON p.work_id = w.id
       WHERE w.archived_at IS NOT NULL
         AND w.id = ANY($1::varchar[])
         AND (
           EXISTS (
             SELECT 1
             FROM unnest($2::varchar[], $3::char(64)[]) AS supplied(work_id, token_hash)
             JOIN collector_access ca ON ca.work_id = supplied.work_id AND ca.token_hash = supplied.token_hash
             JOIN gesso_payments gp ON gp.reference = ca.payment_reference AND gp.status = 'paid'
             WHERE supplied.work_id = w.id AND ca.expires_at > NOW()
           )
           OR EXISTS (
             SELECT 1
             FROM collector_sessions cs
             JOIN collectors c ON c.email = cs.email
             WHERE cs.token_hash = $4 AND cs.expires_at > NOW()
               AND w.id::text = ANY(c.unlocked_ids)
           )
         )
       GROUP BY w.id, a.name
       ORDER BY w.id DESC`,
      [requestedIds, directWorkIds, directTokenHashes, collectorTokenHash]
    );
    const works = await Promise.all(result.rows.map(toPublicWork));
    res.set('Cache-Control', 'no-store').json(works);
  } catch (error) {
    console.error('Could not load archived collector artwork:', error.message);
    res.status(500).json({ error: 'Your archived discoveries could not be loaded.' });
  }
});

// Kept only as an explicit rejection for old clients. Unlocks must follow verified payment.
app.post('/api/works/:id/unlock', (req, res) => {
  res.status(410).json({ error: 'This unlock route has been retired. Complete checkout to unlock the artwork.' });
});

app.get('/api/quote/:id', async (req, res) => {
  try {
    const workResult = await query('SELECT id, price FROM works WHERE id = $1 AND archived_at IS NULL LIMIT 1', [req.params.id]);
    if (!workResult.rows.length) return res.status(404).json({ error: 'Artwork not found.' });
    const { rate, rateDate } = await getUsdZarRate();
    const priceUSD = Number(workResult.rows[0].price) || 3;
    const amountZarCents = Math.round(priceUSD * rate * 100);
    res.set('Cache-Control', 'no-store');
    res.json({
      priceUSD,
      rate,
      rateDate,
      amountZar: (amountZarCents / 100).toFixed(2),
      currency: 'ZAR',
      note: 'Reference exchange rate. Paystack confirms the final amount at checkout.'
    });
  } catch (error) {
    console.error('Could not create currency quote:', error.message);
    res.status(503).json({ error: 'The local price estimate is temporarily unavailable.' });
  }
});

app.get('/api/artists/:id', async (req, res) => {
  try {
    const artistResult = await query(
      'SELECT id, name, bio, profile_image_url FROM artists WHERE id = $1 LIMIT 1',
      [req.params.id]
    );
    if (!artistResult.rows.length) return res.status(404).json({ error: 'Artist not found.' });

    const workResult = await query(
      `SELECT w.*, a.name AS artist_name,
         COALESCE(COUNT(p.reference) FILTER (WHERE p.status = 'paid'), 0)::INTEGER AS paid_unlocks
       FROM works w
       LEFT JOIN artists a ON a.id = w.artist_id
       LEFT JOIN gesso_payments p ON p.work_id = w.id
       WHERE w.artist_id = $1 AND w.archived_at IS NULL
       GROUP BY w.id, a.name
       ORDER BY w.id DESC`,
      [req.params.id]
    );
    const artist = artistResult.rows[0];
    res.json({
      artist: {
        id: artist.id,
        name: artist.name,
        bio: artist.bio,
        profileImageUrl: await signedMediaUrl(artist.profile_image_url)
      },
      works: await Promise.all(workResult.rows.map(toPublicWork))
    });
  } catch (error) {
    console.error('Could not load artist profile:', error.message);
    res.status(500).json({ error: 'Artist profile could not be loaded.' });
  }
});

app.get('/api/profile', requireApiAuth, async (req, res) => {
  res.json({
    id: req.artist.id,
    email: req.artist.email,
    name: req.artist.name,
    bio: req.artist.bio,
    profileImageUrl: await signedMediaUrl(req.artist.profile_image_url)
  });
});

app.post('/api/profile', requireApiAuth, async (req, res) => {
  try {
    const existingResult = await query('SELECT profile_image_url FROM artists WHERE id = $1 LIMIT 1', [req.artist.id]);
    if (!existingResult.rows.length) return res.status(404).json({ error: 'Artist profile not found.' });
    let profileImagePath = existingResult.rows[0].profile_image_url;
    if (req.body.profileImagePath) {
      const accepted = await consumeArtistMediaPath(req.artist.id, 'profileImage', req.body.profileImagePath);
      if (!accepted) return res.status(400).json({ error: 'This profile image upload has expired. Please upload it again.' });
      profileImagePath = req.body.profileImagePath;
    }
    const name = String(req.body.name || req.artist.name || '').trim().slice(0, 255);
    const bio = String(req.body.bio || '').trim().slice(0, 2000);
    const updated = await query(
      'UPDATE artists SET name = $1, bio = $2, profile_image_url = $3 WHERE id = $4 RETURNING id, name, bio, profile_image_url',
      [name, bio, profileImagePath, req.artist.id]
    );
    res.json({
      id: updated.rows[0].id,
      name: updated.rows[0].name,
      bio: updated.rows[0].bio,
      profileImageUrl: await signedMediaUrl(updated.rows[0].profile_image_url)
    });
  } catch (error) {
    console.error('Could not update artist profile:', error.message);
    res.status(500).json({ error: 'Your profile could not be updated.' });
  }
});

app.get('/api/my-works', requireApiAuth, async (req, res) => {
  try {
    const result = await query(
      `SELECT w.*, a.name AS artist_name,
         COALESCE(SUM(p.amount_zar_cents) FILTER (WHERE p.status = 'paid'), 0)::BIGINT AS gross_zar_cents,
         COALESCE(SUM(p.processor_fee_zar_cents) FILTER (WHERE p.status = 'paid'), 0)::BIGINT AS processor_fee_zar_cents,
         COALESCE(SUM(ROUND(p.amount_zar_cents * 0.85)) FILTER (WHERE p.status = 'paid'), 0)::BIGINT AS artist_share_zar_cents,
         COALESCE(SUM(p.amount_zar_cents - ROUND(p.amount_zar_cents * 0.85)) FILTER (WHERE p.status = 'paid'), 0)::BIGINT AS platform_share_zar_cents,
         COALESCE(COUNT(p.reference) FILTER (WHERE p.status = 'paid'), 0)::INTEGER AS paid_unlocks
       FROM works w
       LEFT JOIN artists a ON a.id = w.artist_id
       LEFT JOIN gesso_payments p ON p.work_id = w.id
       WHERE w.artist_id = $1
       GROUP BY w.id, a.name
       ORDER BY w.id DESC`,
      [req.artist.id]
    );
    const works = await Promise.all(result.rows.map(async work => ({
      ...(await toPrivateWork(work)),
      grossZar: Number(work.gross_zar_cents || 0) / 100,
      processorFeesZar: Number(work.processor_fee_zar_cents || 0) / 100,
      artistShareZar: Number(work.artist_share_zar_cents || 0) / 100,
      platformShareZar: Number(work.platform_share_zar_cents || 0) / 100,
      paidUnlocks: Number(work.paid_unlocks || 0)
    })));
    res.json(works);
  } catch (error) {
    console.error('Could not load artist works:', error.message);
    res.status(500).json({ error: 'Your works could not be loaded.' });
  }
});

function normalizeWorkSketches(value) {
  if (!Array.isArray(value)) return [];
  return value.slice(0, 3).map(item => ({
    path: typeof item?.path === 'string' ? item.path : '',
    caption: typeof item?.caption === 'string' ? item.caption.trim().slice(0, 280) : ''
  }));
}

async function ensureNewMediaPaths(artistId, paths) {
  const records = [];
  for (const item of paths) {
    if (!item?.path) continue;
    const result = await query(
      `SELECT path, field FROM artist_media_uploads
       WHERE path = $1 AND artist_id = $2 AND consumed_at IS NULL AND expires_at > NOW()
       LIMIT 1`,
      [item.path, artistId]
    );
    if (!result.rows.length || result.rows[0].field !== item.field || !isArtistMediaPath(artistId, item.field, item.path)) {
      throw Object.assign(new Error('One of your media uploads has expired. Please upload that file again.'), { status: 400 });
    }
    records.push(item.path);
  }
  return records;
}

async function markMediaPathsConsumed(paths) {
  if (!paths.length) return;
  await query('UPDATE artist_media_uploads SET consumed_at = NOW() WHERE path = ANY($1::text[]) AND consumed_at IS NULL', [paths]);
}

app.post('/api/works', requireApiAuth, async (req, res) => {
  try {
    const title = String(req.body.title || '').trim().slice(0, 255);
    if (!title) return res.status(400).json({ error: 'Artwork title is required.' });
    const price = Math.max(1, Math.min(1000, Number.parseInt(req.body.price, 10) || 3));
    const sketches = normalizeWorkSketches(req.body.sketches);
    const newPaths = [];
    const mediaFields = ['coverImagePath', 'audioPath', 'moodAudioPath', 'videoPath'];
    const fieldMap = { coverImagePath: 'coverImage', audioPath: 'audio', moodAudioPath: 'moodAudio', videoPath: 'video' };
    for (const key of mediaFields) {
      if (req.body[key]) newPaths.push({ path: String(req.body[key]), field: fieldMap[key] });
    }
    sketches.forEach(item => {
      if (item.path) newPaths.push({ path: item.path, field: 'sketches' });
    });
    if (!req.body.coverImagePath) return res.status(400).json({ error: 'Add a photo of the artwork before publishing.' });
    const consumedPaths = await ensureNewMediaPaths(req.artist.id, newPaths);
    const sketchPaths = sketches.filter(item => item.path).map(item => item.path);
    const sketchCaptions = sketches.filter(item => item.path).map(item => item.caption);
    const newWork = {
      id: Date.now().toString(), artist_id: req.artist.id, title,
      medium: String(req.body.medium || '').trim().slice(0, 255), price,
      color: 'linear-gradient(45deg, #e8e4dc, #f5f3ef)',
      audio_url: req.body.audioPath || null,
      sketch_urls: sketchPaths, sketch_captions: sketchCaptions,
      mood_audio_url: req.body.moodAudioPath || null,
      video_url: req.body.videoPath || null,
      cover_image_url: req.body.coverImagePath
    };
    await query(
      `INSERT INTO works (id, artist_id, title, medium, price, color, audio_url, sketch_urls, sketch_captions, mood_audio_url, video_url, cover_image_url)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9::jsonb, $10, $11, $12)`,
      [newWork.id, newWork.artist_id, newWork.title, newWork.medium, newWork.price, newWork.color,
        newWork.audio_url, newWork.sketch_urls, JSON.stringify(newWork.sketch_captions),
        newWork.mood_audio_url, newWork.video_url, newWork.cover_image_url]
    );
    await markMediaPathsConsumed(consumedPaths);
    res.status(201).json(await toPrivateWork(newWork));
  } catch (error) {
    console.error('Artwork creation failed:', error.message);
    res.status(Number(error.status) || 500).json({ error: error.status ? error.message : 'Artwork could not be published.' });
  }
});

app.post('/api/works/:id/edit', requireApiAuth, async (req, res) => {
  try {
    const result = await query('SELECT * FROM works WHERE id = $1 AND artist_id = $2 LIMIT 1', [req.params.id, req.artist.id]);
    if (!result.rows.length) return res.status(404).json({ error: 'Artwork not found.' });
    const work = result.rows[0];
    const existingSketches = Array.isArray(work.sketch_urls) ? work.sketch_urls : [];
    const existingCaptionSlots = normalizeSketchCaptions(work.sketch_captions);
    const requestedSketches = Array.isArray(req.body.sketches) ? req.body.sketches : existingSketches.map((path, index) => ({ path, caption: existingCaptionSlots[index] || '' }));
    const normalizedSketches = normalizeWorkSketches(requestedSketches);
    const existingPaths = new Set([
      work.cover_image_url, work.audio_url, work.mood_audio_url, work.video_url,
      ...existingSketches
    ].filter(Boolean).map(value => storagePathFromValue(value) || value));
    const newPaths = [];
    const fieldMap = { coverImagePath: 'coverImage', audioPath: 'audio', moodAudioPath: 'moodAudio', videoPath: 'video' };
    for (const [key, field] of Object.entries(fieldMap)) {
      const value = req.body[key];
      if (value && !existingPaths.has(value)) newPaths.push({ path: String(value), field });
    }
    for (const item of normalizedSketches) {
      if (item.path && !existingPaths.has(item.path)) newPaths.push({ path: item.path, field: 'sketches' });
    }
    const consumedPaths = await ensureNewMediaPaths(req.artist.id, newPaths);
    const coverPath = req.body.coverImagePath || work.cover_image_url;
    const audioPath = req.body.audioPath || work.audio_url;
    const moodPath = req.body.moodAudioPath || work.mood_audio_url;
    const videoPath = req.body.videoPath || work.video_url;
    const sketchPaths = normalizedSketches.filter(item => item.path).map(item => storagePathFromValue(item.path) || item.path);
    const sketchCaptions = normalizedSketches.filter(item => item.path).map(item => item.caption);
    const updated = await query(
      `UPDATE works SET title = $1, medium = $2, price = $3, cover_image_url = $4,
       audio_url = $5, sketch_urls = $6, sketch_captions = $7::jsonb, mood_audio_url = $8, video_url = $9
       WHERE id = $10 AND artist_id = $11 RETURNING *`,
      [
        String(req.body.title || work.title).trim().slice(0, 255),
        String(req.body.medium ?? work.medium ?? '').trim().slice(0, 255),
        Math.max(1, Math.min(1000, Number.parseInt(req.body.price, 10) || Number(work.price) || 3)),
        coverPath, audioPath, sketchPaths, JSON.stringify(sketchCaptions), moodPath, videoPath,
        req.params.id, req.artist.id
      ]
    );
    await markMediaPathsConsumed(consumedPaths);
    res.json({ success: true, work: await toPrivateWork(updated.rows[0]) });
  } catch (error) {
    console.error('Artwork update failed:', { message: error.message, code: error.code || null, detail: error.detail || null, column: error.column || null });
    res.status(Number(error.status) || 500).json({ error: error.status ? error.message : 'Artwork could not be updated. Your existing artwork has not been intentionally removed.' });
  }
});

app.patch('/api/works/:id/archive', requireApiAuth, async (req, res) => {
  if (typeof req.body?.archived !== 'boolean') {
    return res.status(400).json({ error: 'Choose whether this artwork should be archived or restored.' });
  }
  const shouldArchive = req.body.archived;
  try {
    const result = await query(
      `UPDATE works
       SET archived_at = CASE WHEN $3::boolean THEN COALESCE(archived_at, NOW()) ELSE NULL END
       WHERE id = $1 AND artist_id = $2
       RETURNING archived_at`,
      [req.params.id, req.artist.id, shouldArchive]
    );
    if (!result.rowCount) return res.status(404).json({ error: 'Artwork not found.' });
    res.set('Cache-Control', 'no-store').json({ success: true, archivedAt: result.rows[0].archived_at });
  } catch (error) {
    console.error('Artwork archive update failed:', error.message);
    res.status(500).json({ error: 'Artwork status could not be updated.' });
  }
});

// Hard deletion is intentionally retired: payment and collector records must remain auditable.
app.delete('/api/works/:id', requireApiAuth, (req, res) => {
  res.status(410).json({ error: 'Artwork is archived instead of deleted so its payment history and collector access stay protected.' });
});

// A payment receipt email is required by Paystack; it does not create a Gesso buyer account.
app.post('/api/checkout/:id', checkoutLimiter, async (req, res) => {
  const email = typeof req.body.email === 'string' ? req.body.email.trim().toLowerCase() : '';
  if (!isValidEmail(email)) return res.status(400).json({ error: 'Enter an email for your payment receipt.' });
  if (!/^sk_(test|live)_/.test(process.env.PAYSTACK_SECRET_KEY || '')) {
    return res.status(503).json({ error: 'Secure checkout is not configured yet.' });
  }

  try {
    const workResult = await query('SELECT * FROM works WHERE id = $1 AND archived_at IS NULL LIMIT 1', [req.params.id]);
    if (!workResult.rows.length) return res.status(404).json({ error: 'Artwork not found.' });
    const work = workResult.rows[0];
    const { rate, rateDate } = await getUsdZarRate();
    const amountZarCents = Math.round(Number(work.price) * rate * 100);
    if (!Number.isFinite(amountZarCents) || amountZarCents < 100) {
      return res.status(400).json({ error: 'This artwork price is below the payment provider minimum.' });
    }

    const reference = `gesso_${Date.now()}_${crypto.randomBytes(6).toString('hex')}`;
    await query(
      `INSERT INTO gesso_payments
       (reference, work_id, artist_id, buyer_email, price_usd, usd_zar_rate, rate_date, amount_zar_cents, status)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 'pending')`,
      [reference, work.id, work.artist_id, email, Number(work.price), rate, rateDate, amountZarCents]
    );

    // Paystack appends the transaction reference to callback_url itself.
    // Do not pre-populate a ?reference= query parameter here: duplicate query
    // keys can be parsed by Express as an array and break callback handling.
    const callbackUrl = `${appUrl(req)}/api/paystack/callback`;
    const providerResponse = await fetch('https://api.paystack.co/transaction/initialize', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${process.env.PAYSTACK_SECRET_KEY}`,
        'Content-Type': 'application/json',
        Accept: 'application/json'
      },
      signal: AbortSignal.timeout(15_000),
      body: JSON.stringify({
        reference,
        email,
        amount: amountZarCents,
        currency: 'ZAR',
        callback_url: callbackUrl,
        metadata: {
          work_id: work.id,
          price_usd: Number(work.price),
          usd_zar_rate: rate,
          rate_date: rateDate,
          platform: 'gesso'
        }
      })
    });
    const providerData = await providerResponse.json().catch(() => ({}));
    if (!providerResponse.ok || !providerData.status || !providerData.data?.authorization_url) {
      await query('UPDATE gesso_payments SET status = $1 WHERE reference = $2', ['initialization_failed', reference]);
      console.error('Paystack initialize failed:', providerData);
      return res.status(502).json({ error: providerData.message || 'Secure checkout could not be started.' });
    }

    // Prepare a browser-bound access token before the visitor leaves for
    // Paystack. It remains unusable until the matching payment is verified
    // and marked paid, which also allows webhook-only confirmation to restore
    // access if the visitor never makes it back through the callback URL.
    const accessToken = crypto.randomBytes(32).toString('hex');
    await query(
      `INSERT INTO collector_access (token_hash, work_id, payment_reference, expires_at)
       VALUES ($1, $2, $3, NOW() + INTERVAL '365 days')`,
      [sha256(accessToken), work.id, reference]
    );
    res.cookie(`gesso_art_${work.id}`, accessToken, secureCookieOptions(365 * 24 * 60 * 60 * 1000));

    res.set('Cache-Control', 'no-store').json({
      url: providerData.data.authorization_url,
      reference,
      amountZar: (amountZarCents / 100).toFixed(2),
      currency: 'ZAR',
      rateDate
    });
  } catch (error) {
    console.error('Checkout initialization failed:', error.message);
    res.status(500).json({ error: 'Secure checkout could not be started.' });
  }
});

async function verifyPaystackTransaction(reference, payment) {
  if (!process.env.PAYSTACK_SECRET_KEY) throw new Error('Paystack is not configured.');
  const verifyResponse = await fetch(`https://api.paystack.co/transaction/verify/${encodeURIComponent(reference)}`, {
    headers: { Authorization: `Bearer ${process.env.PAYSTACK_SECRET_KEY}`, Accept: 'application/json' },
    signal: AbortSignal.timeout(15_000)
  });
  const verifyData = await verifyResponse.json().catch(() => ({}));
  const transaction = verifyData?.data;
  const valid = verifyResponse.ok && verifyData.status && transaction?.status === 'success'
    && transaction.reference === reference
    && String(transaction.customer?.email || '').toLowerCase() === String(payment.buyer_email).toLowerCase()
    && String(transaction.metadata?.work_id || '') === String(payment.work_id)
    && transaction.currency === 'ZAR'
    && Number(transaction.amount) === Number(payment.amount_zar_cents);
  return { valid: Boolean(valid), transaction, transactionStatus: String(transaction?.status || ''), providerOk: verifyResponse.ok && Boolean(verifyData.status) };
}

async function markPaymentAsPaid(reference, transaction) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const updated = await client.query(
      `UPDATE gesso_payments
       SET status = 'paid', paid_at = COALESCE(paid_at, NOW()), processor_fee_zar_cents = COALESCE($1, processor_fee_zar_cents)
       WHERE reference = $2 AND status IN ('pending', 'failed')
       RETURNING work_id`,
      [Number.isFinite(Number(transaction?.fees)) ? Number(transaction.fees) : null, reference]
    );
    if (updated.rowCount) {
      await client.query('UPDATE works SET unlocks = COALESCE(unlocks, 0) + 1 WHERE id = $1', [updated.rows[0].work_id]);
    }
    await client.query('COMMIT');
    return updated.rows[0]?.work_id || null;
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

async function verifyPaystackTagOrder(reference, order) {
  if (!process.env.PAYSTACK_SECRET_KEY) throw new Error('Paystack is not configured.');
  const response = await fetch(`https://api.paystack.co/transaction/verify/${encodeURIComponent(reference)}`, {
    headers: { Authorization: `Bearer ${process.env.PAYSTACK_SECRET_KEY}`, Accept: 'application/json' },
    signal: AbortSignal.timeout(15_000)
  });
  const payload = await response.json().catch(() => ({}));
  const transaction = payload?.data;
  const valid = response.ok && payload.status && transaction?.status === 'success'
    && transaction.reference === reference
    && String(transaction.customer?.email || '').toLowerCase() === String(order.artist_email).toLowerCase()
    && String(transaction.metadata?.order_type || '') === 'qr_label'
    && String(transaction.metadata?.tag_order_id || '') === String(order.id)
    && String(transaction.metadata?.work_id || '') === String(order.work_id)
    && transaction.currency === 'ZAR'
    && Number(transaction.amount) === Number(order.amount_zar_cents);
  return { valid: Boolean(valid), transaction, transactionStatus: String(transaction?.status || ''), providerOk: response.ok && Boolean(payload.status) };
}

async function markTagOrderPaid(reference, transaction) {
  const result = await query(
    `UPDATE gesso_tag_orders
     SET status = 'paid', paid_at = COALESCE(paid_at, NOW()),
         processor_fee_zar_cents = COALESCE($1, processor_fee_zar_cents), updated_at = NOW()
     WHERE payment_reference = $2 AND status IN ('pending', 'failed')
     RETURNING id, artist_email, work_title, quantity, amount_zar_cents`,
    [Number.isFinite(Number(transaction?.fees)) ? Number(transaction.fees) : null, reference]
  );
  if (result.rowCount && resend) {
    const order = result.rows[0];
    await resend.emails.send({
      from: process.env.RESEND_FROM_EMAIL || 'Gesso <onboarding@resend.dev>',
      to: order.artist_email,
      subject: 'Your Gesso artwork labels are ordered',
      text: `Your order for ${order.quantity} printed label(s) for “${order.work_title}” has been paid and is in the Gesso fulfilment queue. Total: R${(Number(order.amount_zar_cents) / 100).toFixed(2)}. You can follow its progress in My label orders.`
    }).catch(error => console.error('Could not send label order confirmation:', error.message));
  }
  return result.rows[0] || null;
}

// Paystack webhook: signed and idempotent, so a paid transaction is recorded even if the visitor closes checkout before returning.
app.post('/api/paystack/webhook', async (req, res) => {
  const signatureIsValid = verifyPaystackWebhookSignature({
    rawBody: req.rawBody,
    signatureHeader: req.get('Paystack-Signature') || '',
    legacySignatureHeader: req.get('x-paystack-signature') || '',
    webhookSecret: PAYSTACK_WEBHOOK_SECRET,
    previousWebhookSecret: PAYSTACK_WEBHOOK_SECRET_PREVIOUS,
    apiSecret: process.env.PAYSTACK_SECRET_KEY || ''
  });
  if (!signatureIsValid) return res.sendStatus(401);
  const event = String(req.body?.event || '');
  const reference = String(req.body?.data?.reference || req.body?.data?.transaction_reference || '');
  if (!reference) return res.sendStatus(200);

  try {
    if (event === 'charge.failed') {
      await Promise.all([
        query(`UPDATE gesso_payments SET status = 'failed' WHERE reference = $1 AND status = 'pending'`, [reference]),
        query(`UPDATE gesso_tag_orders SET status = 'failed', updated_at = NOW() WHERE payment_reference = $1 AND status = 'pending'`, [reference])
      ]);
      return res.sendStatus(200);
    }
    if (event !== 'charge.success') return res.sendStatus(200);

    const artworkResult = await query('SELECT * FROM gesso_payments WHERE reference = $1 LIMIT 1', [reference]);
    if (artworkResult.rows.length) {
      const verification = await verifyPaystackTransaction(reference, artworkResult.rows[0]);
      if (!verification.valid) {
        console.warn('Paystack charge.success did not match its Gesso artwork payment:', reference);
        return res.sendStatus(200);
      }
      await markPaymentAsPaid(reference, verification.transaction);
      return res.sendStatus(200);
    }

    const tagResult = await query('SELECT * FROM gesso_tag_orders WHERE payment_reference = $1 LIMIT 1', [reference]);
    if (!tagResult.rows.length) {
      console.warn('Paystack sent a successful charge for an unknown Gesso reference:', reference);
      return res.sendStatus(200);
    }
    const tagVerification = await verifyPaystackTagOrder(reference, tagResult.rows[0]);
    if (!tagVerification.valid) {
      console.warn('Paystack charge.success did not match its Gesso label order:', reference);
      return res.sendStatus(200);
    }
    await markTagOrderPaid(reference, tagVerification.transaction);
    return res.sendStatus(200);
  } catch (error) {
    console.error('Paystack webhook processing failed:', error.message);
    return res.sendStatus(500);
  }
});

function queryStringValues(value) {
  const values = Array.isArray(value) ? value : [value];
  return values
    .filter(item => typeof item === 'string' && item.trim())
    .map(item => item.trim());
}

app.get('/api/paystack/callback', async (req, res) => {
  const references = queryStringValues(req.query.reference);
  const trxrefs = queryStringValues(req.query.trxref);
  const reference = references.at(-1) || trxrefs.at(-1) || '';
  if (!reference) {
    console.warn('Paystack callback arrived without a transaction reference. Query keys:', Object.keys(req.query));
    return res.redirect('/?payment=missing-reference');
  }

  try {
    const paymentResult = await query('SELECT * FROM gesso_payments WHERE reference = $1 LIMIT 1', [reference]);
    if (paymentResult.rows.length) {
      const payment = paymentResult.rows[0];
      const verification = await verifyPaystackTransaction(reference, payment);
      if (!verification.valid) {
        if (verification.transactionStatus === 'failed') {
          await query("UPDATE gesso_payments SET status = 'failed' WHERE reference = $1 AND status = 'pending'", [reference]);
          return res.redirect(`/index.html?id=${encodeURIComponent(payment.work_id)}&payment=failed`);
        }
        return res.redirect(`/index.html?id=${encodeURIComponent(payment.work_id)}&payment=processing`);
      }
      await markPaymentAsPaid(reference, verification.transaction);
      const accessToken = crypto.randomBytes(32).toString('hex');
      await query(
        `INSERT INTO collector_access (token_hash, work_id, payment_reference, expires_at)
         VALUES ($1, $2, $3, NOW() + INTERVAL '365 days')`,
        [sha256(accessToken), payment.work_id, reference]
      );
      res.cookie(`gesso_art_${payment.work_id}`, accessToken, secureCookieOptions(365 * 24 * 60 * 60 * 1000));
      return res.redirect(`/art.html?id=${encodeURIComponent(payment.work_id)}&owned=true`);
    }

    const orderResult = await query('SELECT * FROM gesso_tag_orders WHERE payment_reference = $1 LIMIT 1', [reference]);
    if (orderResult.rows.length) {
      const order = orderResult.rows[0];
      const verification = await verifyPaystackTagOrder(reference, order);
      if (!verification.valid) {
        if (verification.transactionStatus === 'failed') {
          await query("UPDATE gesso_tag_orders SET status = 'failed', updated_at = NOW() WHERE id = $1 AND status = 'pending'", [order.id]);
          return res.redirect('/label-orders.html?payment=failed');
        }
        return res.redirect('/label-orders.html?payment=processing');
      }
      await markTagOrderPaid(reference, verification.transaction);
      return res.redirect(`/label-orders.html?order=${encodeURIComponent(order.id)}&payment=success`);
    }
    return res.redirect('/?payment=not-found');
  } catch (error) {
    console.error('Paystack verification failed:', error.message);
    return res.redirect('/?payment=verification-error');
  }
});

// Sync preferences for a collector who has already recovered their private collection.
// The active server-side session determines which artwork IDs may be updated.
app.post('/api/collector/preferences', collectorPreferencesLimiter, async (req, res) => {
  res.set('Cache-Control', 'no-store');
  const sessionToken = req.cookies?.gesso_collector_session;
  if (!sessionToken) return res.status(401).json({ error: 'Open your private collection link to enable cloud syncing.' });

  try {
    const sessionResult = await query(
      `SELECT c.email, c.unlocked_ids
       FROM collector_sessions s
       JOIN collectors c ON c.email = s.email
       WHERE s.token_hash = $1 AND s.expires_at > NOW()
       LIMIT 1`,
      [sha256(sessionToken)]
    );
    if (!sessionResult.rows.length) return res.status(401).json({ error: 'Your collection session has expired. Request a fresh private link.' });

    const email = sessionResult.rows[0].email;
    const existingIds = (sessionResult.rows[0].unlocked_ids || []).map(String);
    const requestedIds = Array.isArray(req.body.unlockedIds) ? [...new Set(req.body.unlockedIds.map(String))].slice(0, 100) : [];
    const newlyVerifiedIds = [];
    for (const id of requestedIds) {
      if (/^[a-zA-Z0-9_-]{1,80}$/.test(id) && !existingIds.includes(id) && await hasCollectorAccess(req, id)) newlyVerifiedIds.push(id);
    }
    const verifiedIds = [...new Set([...existingIds, ...newlyVerifiedIds])];
    const verifiedSet = new Set(verifiedIds);
    const validId = id => /^[a-zA-Z0-9_-]{1,80}$/.test(String(id)) && verifiedSet.has(String(id));

    const hasFavouriteIds = Array.isArray(req.body.favouriteIds);
    const rawFavouriteIds = hasFavouriteIds ? req.body.favouriteIds : [];
    const favouriteIds = [...new Set(rawFavouriteIds.map(String).filter(validId))].slice(0, 100);

    const hasNotes = req.body.notes && typeof req.body.notes === 'object' && !Array.isArray(req.body.notes);
    const rawNotes = hasNotes ? req.body.notes : {};
    const notes = Object.fromEntries(Object.entries(rawNotes).slice(0, 100).flatMap(([id, value]) => {
      if (!validId(id) || typeof value !== 'string') return [];
      const note = value.trim().slice(0, 500);
      return note ? [[String(id), note]] : [];
    }));

    const hasTrailMemories = req.body.trailMemories && typeof req.body.trailMemories === 'object' && !Array.isArray(req.body.trailMemories);
    const rawTrailMemories = hasTrailMemories ? req.body.trailMemories : {};
    const trailMemories = Object.fromEntries(Object.entries(rawTrailMemories).slice(0, 100).flatMap(([id, value]) => {
      if (!validId(id) || !value || typeof value !== 'object' || Array.isArray(value)) return [];
      const place = typeof value.place === 'string' ? value.place.trim().slice(0, 120) : '';
      const memory = typeof value.memory === 'string' ? value.memory.trim().slice(0, 280) : '';
      return (place || memory) ? [[String(id), { place, memory }]] : [];
    }));

    const existingResult = await query(
      'SELECT favourite_ids, notes, trail_memories FROM collectors WHERE email = $1 LIMIT 1',
      [email]
    );
    const existing = existingResult.rows[0] || {};
    const existingFavourites = (existing.favourite_ids || []).map(String);
    const mergedFavourites = hasFavouriteIds
      ? [...existingFavourites.filter(id => !verifiedSet.has(id)), ...favouriteIds]
      : existingFavourites;
    const mergedNotes = { ...(existing.notes || {}) };
    const mergedTrailMemories = { ...(existing.trail_memories || {}) };

    if (hasNotes) {
      for (const id of verifiedSet) {
        if (Object.prototype.hasOwnProperty.call(notes, id)) mergedNotes[id] = notes[id];
        else delete mergedNotes[id];
      }
    }
    if (hasTrailMemories) {
      for (const id of verifiedSet) {
        if (Object.prototype.hasOwnProperty.call(trailMemories, id)) mergedTrailMemories[id] = trailMemories[id];
        else delete mergedTrailMemories[id];
      }
    }

    await query(
      `UPDATE collectors
       SET unlocked_ids = $2, favourite_ids = $3, notes = $4, trail_memories = $5
       WHERE email = $1`,
      [email, verifiedIds, [...new Set(mergedFavourites)], JSON.stringify(mergedNotes), JSON.stringify(mergedTrailMemories)]
    );

    res.set('Cache-Control', 'no-store');
    res.json({ success: true, message: 'Your collection is synced.' });
  } catch (error) {
    console.error('Could not sync collector preferences:', error.message);
    res.status(500).json({ error: 'Your collection changes could not be synced just now.' });
  }
});

// Save the current collector's verified discoveries and send a time-limited collection link.
app.post('/api/save-collection', collectionSaveLimiter, async (req, res) => {
  const email = typeof req.body.email === 'string' ? req.body.email.trim().toLowerCase() : '';
  const unlockedIds = Array.isArray(req.body.unlockedIds) ? [...new Set(req.body.unlockedIds.map(String))].slice(0, 100) : [];
  const hasFavouriteIds = Array.isArray(req.body.favouriteIds);
  const favouriteIds = hasFavouriteIds ? [...new Set(req.body.favouriteIds.map(String))].slice(0, 100) : [];
  const hasNotes = req.body.notes && typeof req.body.notes === 'object' && !Array.isArray(req.body.notes);
  const rawNotes = hasNotes ? req.body.notes : {};
  const notes = Object.fromEntries(Object.entries(rawNotes).slice(0, 100).flatMap(([id, value]) => {
    if (typeof value !== 'string' || !/^[a-zA-Z0-9_-]{1,80}$/.test(String(id))) return [];
    const note = value.trim().slice(0, 500);
    return note ? [[String(id), note]] : [];
  }));
  const hasTrailMemories = req.body.trailMemories && typeof req.body.trailMemories === 'object' && !Array.isArray(req.body.trailMemories);
  const rawTrailMemories = hasTrailMemories ? req.body.trailMemories : {};
  const trailMemories = Object.fromEntries(Object.entries(rawTrailMemories).slice(0, 100).flatMap(([id, value]) => {
    if (!/^[a-zA-Z0-9_-]{1,80}$/.test(String(id)) || !value || typeof value !== 'object' || Array.isArray(value)) return [];
    const place = typeof value.place === 'string' ? value.place.trim().slice(0, 120) : '';
    const memory = typeof value.memory === 'string' ? value.memory.trim().slice(0, 280) : '';
    return (place || memory) ? [[String(id), { place, memory }]] : [];
  }));

  if (!isValidEmail(email)) return res.status(400).json({ error: 'Enter a valid email address.' });
  if (!unlockedIds.length) return res.status(400).json({ error: 'Unlock an artwork before saving a collection.' });

  try {
    const verifiedIds = [];
    for (const id of unlockedIds) {
      if (await hasCollectorAccess(req, id)) verifiedIds.push(id);
    }
    if (!verifiedIds.length) return res.status(403).json({ error: 'This browser does not have any verified artwork unlocks to save.' });

    const existing = await query('SELECT unlocked_ids, favourite_ids, notes, trail_memories FROM collectors WHERE email = $1 LIMIT 1', [email]);
    const existingIds = (existing.rows[0]?.unlocked_ids || []).map(String);
    const existingFavourites = (existing.rows[0]?.favourite_ids || []).map(String);
    const existingNotes = existing.rows[0]?.notes || {};
    const existingTrailMemories = existing.rows[0]?.trail_memories || {};
    const mergedIds = [...new Set([...existingIds, ...verifiedIds])];

    // Replace the saved preferences for artworks verified in this browser, while
    // preserving preferences belonging to other already-saved artworks.
    const verifiedSet = new Set(verifiedIds.map(String));
    const mergedFavourites = hasFavouriteIds
      ? [
          ...existingFavourites.filter(id => !verifiedSet.has(id)),
          ...favouriteIds.map(String).filter(id => verifiedSet.has(id) && mergedIds.includes(id))
        ]
      : existingFavourites;
    const mergedNotes = { ...existingNotes };
    const mergedTrailMemories = { ...existingTrailMemories };
    if (hasNotes) {
      for (const id of verifiedSet) {
        if (Object.prototype.hasOwnProperty.call(notes, id)) mergedNotes[id] = notes[id];
        else delete mergedNotes[id];
      }
    }
    if (hasTrailMemories) {
      for (const id of verifiedSet) {
        if (Object.prototype.hasOwnProperty.call(trailMemories, id)) mergedTrailMemories[id] = trailMemories[id];
        else delete mergedTrailMemories[id];
      }
    }

    await query(
      `INSERT INTO collectors (email, unlocked_ids, favourite_ids, notes, trail_memories)
       VALUES ($1, $2, $3, $4, $5)
       ON CONFLICT (email) DO UPDATE SET
         unlocked_ids = EXCLUDED.unlocked_ids,
         favourite_ids = EXCLUDED.favourite_ids,
         notes = EXCLUDED.notes,
         trail_memories = EXCLUDED.trail_memories`,
      [email, mergedIds, mergedFavourites, JSON.stringify(mergedNotes), JSON.stringify(mergedTrailMemories)]
    );

    const token = crypto.randomBytes(32).toString('hex');
    await query(
      'INSERT INTO collector_magic_links (token_hash, email, expires_at) VALUES ($1, $2, NOW() + INTERVAL \'7 days\')',
      [sha256(token), email]
    );
    const magicLink = `${appUrl(req)}/confirm-link.html?type=collection&token=${encodeURIComponent(token)}`;

    if (resend) {
      await resend.emails.send({
        from: process.env.RESEND_FROM_EMAIL || 'Gesso <onboarding@resend.dev>',
        to: email,
        subject: 'Your Gesso collection is ready',
        html: `<div style="font-family:Arial,sans-serif;line-height:1.6;color:#19191C"><h1 style="font-family:Georgia,serif;font-weight:400">Keep your discoveries close.</h1><p>Your Gesso Art Trail is waiting. This private link is valid for seven days.</p><p><a href="${magicLink}" style="display:inline-block;padding:13px 22px;background:#292EFF;color:#fff;border-radius:30px;text-decoration:none">Open my collection</a></p><p style="color:#686970">You can save a fresh link from your collection page any time.</p></div>`
      });
    } else if (process.env.NODE_ENV !== 'production') {
      console.log(`\nGESSO COLLECTION LINK FOR ${email}\n${magicLink}\n`);
    } else {
      return res.status(503).json({ error: 'Collection email delivery is not configured yet.' });
    }

    res.json({ success: true, message: 'Your private collection link is on its way.' });
  } catch (error) {
    console.error('Could not save collection:', error.message);
    res.status(500).json({ error: 'Your collection could not be saved just now.' });
  }
});

app.get('/api/recover-collection', (req, res) => {
  const token = typeof req.query.token === 'string' ? req.query.token : '';
  return res.redirect(`/confirm-link.html?type=collection&token=${encodeURIComponent(token)}`);
});

app.post('/api/recover-collection', async (req, res) => {
  const token = typeof req.body?.token === 'string' ? req.body.token : '';
  if (!/^[a-f0-9]{64}$/i.test(token)) return res.status(400).json({ error: 'A valid private collection link is required.' });
  try {
    const linkResult = await query(
      `DELETE FROM collector_magic_links
       WHERE token_hash = $1 AND expires_at > NOW()
       RETURNING email`,
      [sha256(token)]
    );
    if (!linkResult.rows.length) return res.status(410).json({ error: 'This collection link has expired or has already been used. Request a fresh one.' });
    const email = linkResult.rows[0].email;
    const collectorResult = await query('SELECT 1 FROM collectors WHERE email = $1 LIMIT 1', [email]);
    if (!collectorResult.rows.length) return res.status(404).json({ error: 'No saved collection was found.' });
    const sessionToken = crypto.randomBytes(32).toString('hex');
    await query(
      `INSERT INTO collector_sessions (token_hash, email, expires_at) VALUES ($1, $2, NOW() + INTERVAL '30 days')`,
      [sha256(sessionToken), email]
    );
    res.cookie('gesso_collector_session', sessionToken, secureCookieOptions(30 * 24 * 60 * 60 * 1000));
    res.set('Cache-Control', 'no-store').json({ success: true, redirect: '/collection.html' });
  } catch (error) {
    console.error('Could not recover collection:', error.message);
    res.status(500).json({ error: 'Your collection could not be recovered just now.' });
  }
});

// Restore an already-authenticated collector session on later visits so preference
// edits continue syncing without asking the collector to open another email link.
app.get('/api/collector/session', async (req, res) => {
  res.set('Cache-Control', 'no-store');
  const sessionToken = req.cookies?.gesso_collector_session;
  if (!sessionToken) return res.status(401).json({ error: 'No active collector session.' });

  try {
    const result = await query(
      `SELECT c.email, c.unlocked_ids, c.favourite_ids, c.notes, c.trail_memories
       FROM collector_sessions s
       JOIN collectors c ON c.email = s.email
       WHERE s.token_hash = $1 AND s.expires_at > NOW()
       LIMIT 1`,
      [sha256(sessionToken)]
    );
    if (!result.rows.length) return res.status(401).json({ error: 'Your collection session has expired.' });

    const collector = result.rows[0];
    res.set('Cache-Control', 'no-store');
    res.json({
      success: true,
      email: collector.email,
      unlockedIds: collector.unlocked_ids || [],
      favouriteIds: collector.favourite_ids || [],
      notes: collector.notes || {},
      trailMemories: collector.trail_memories || {}
    });
  } catch (error) {
    console.error('Could not restore collector session:', error.message);
    res.status(500).json({ error: 'Your collection could not be restored just now.' });
  }
});

app.post('/api/report/:id', contentReportLimiter, async (req, res) => {
  const reason = String(req.body?.reason || '').trim().slice(0, 80);
  const details = String(req.body?.details || '').trim().slice(0, 1000);
  const reporterEmail = String(req.body?.email || '').trim().toLowerCase();
  if (!['copyright', 'inappropriate', 'misleading', 'other'].includes(reason)) {
    return res.status(400).json({ error: 'Choose a valid reason for reporting this artwork.' });
  }
  if (reporterEmail && !isValidEmail(reporterEmail)) return res.status(400).json({ error: 'Enter a valid email address or leave it blank.' });
  try {
    const work = await query('SELECT id FROM works WHERE id = $1 LIMIT 1', [req.params.id]);
    if (!work.rows.length) return res.status(404).json({ error: 'Artwork not found.' });
    await query(
      'INSERT INTO content_reports (work_id, reason, details, reporter_email) VALUES ($1, $2, $3, $4)',
      [req.params.id, reason, details || null, reporterEmail || null]
    );
    res.status(201).json({ success: true, message: 'Thank you. Your report has been sent to the Gesso team for review.' });
  } catch (error) {
    console.error('Could not save content report:', error.message);
    res.status(500).json({ error: 'Your report could not be submitted. Please contact Gesso support.' });
  }
});

app.post('/api/support', supportMessageLimiter, async (req, res) => {
  const email = String(req.body?.email || '').trim().toLowerCase();
  const topic = String(req.body?.topic || '').trim().slice(0, 80);
  const message = String(req.body?.message || '').trim().slice(0, 3000);
  const reference = String(req.body?.reference || '').trim().slice(0, 120);
  if (!isValidEmail(email) || !topic || message.length < 10) {
    return res.status(400).json({ error: 'Enter a valid email, choose a topic and include a little more detail.' });
  }
  try {
    const inserted = await query(
      'INSERT INTO support_messages (email, topic, message, reference) VALUES ($1, $2, $3, $4) RETURNING id',
      [email, topic, message, reference || null]
    );
    if (resend && SUPPORT_EMAIL) {
      await resend.emails.send({
        from: process.env.RESEND_FROM_EMAIL || 'Gesso <onboarding@resend.dev>',
        to: SUPPORT_EMAIL,
        replyTo: email,
        subject: `Gesso support · ${topic}`,
        text: `From: ${email}\nReference: ${reference || 'Not supplied'}\n\n${message}`
      }).catch(error => console.error('Support ticket saved, but notification email failed:', error.message));
    }
    res.status(201).json({ success: true, ticket: `G-${inserted.rows[0].id}`, message: 'Your message has reached the Gesso team.' });
  } catch (error) {
    console.error('Could not save support message:', error.message);
    res.status(500).json({ error: 'Your message could not be sent. Please try again.' });
  }
});

function tagOrderPublic(row) {
  return {
    id: row.id,
    paymentReference: row.payment_reference,
    workId: row.work_id,
    workTitle: row.work_title,
    quantity: Number(row.quantity),
    unitPriceZar: Number(row.unit_price_zar_cents) / 100,
    deliveryZar: Number(row.delivery_zar_cents) / 100,
    totalZar: Number(row.amount_zar_cents) / 100,
    processorFeeZar: row.processor_fee_zar_cents === null ? null : Number(row.processor_fee_zar_cents) / 100,
    status: row.status,
    recipientName: row.recipient_name,
    phone: row.phone,
    addressLine1: row.address_line1,
    addressLine2: row.address_line2,
    suburb: row.suburb,
    city: row.city,
    province: row.province,
    postalCode: row.postal_code,
    deliveryNotes: row.delivery_notes,
    trackingNumber: row.tracking_number,
    courierNote: row.courier_note,
    createdAt: row.created_at,
    paidAt: row.paid_at,
    dispatchedAt: row.dispatched_at,
    deliveredAt: row.delivered_at,
    artistName: row.artist_name || null,
    artistEmail: row.artist_email || null
  };
}

app.get('/api/tag-orders/config', requireApiAuth, (req, res) => {
  const pricing = configuredTagPricing();
  res.set('Cache-Control', 'no-store').json({
    canOrder: Boolean(pricing && /^sk_(test|live)_/.test(process.env.PAYSTACK_SECRET_KEY || '')),
    unitPriceZar: pricing ? pricing.unitPriceZarCents / 100 : null,
    deliveryZar: pricing ? pricing.deliveryZarCents / 100 : 0,
    maxQuantity: 50,
    currency: 'ZAR'
  });
});

app.post('/api/tag-orders', requireApiAuth, checkoutLimiter, async (req, res) => {
  const pricing = configuredTagPricing();
  if (!pricing) return res.status(503).json({ error: 'Printed label pricing has not been configured yet. Your artwork QR is ready to download and print yourself.' });
  if (!/^sk_(test|live)_/.test(process.env.PAYSTACK_SECRET_KEY || '')) {
    return res.status(503).json({ error: 'Secure label checkout is not configured yet.' });
  }
  const workId = String(req.body?.workId || '').trim();
  const quantity = Number(req.body?.quantity);
  const recipientName = String(req.body?.recipientName || '').trim().slice(0, 160);
  const phone = String(req.body?.phone || '').trim().slice(0, 40);
  const addressLine1 = String(req.body?.addressLine1 || '').trim().slice(0, 200);
  const addressLine2 = String(req.body?.addressLine2 || '').trim().slice(0, 200);
  const suburb = String(req.body?.suburb || '').trim().slice(0, 120);
  const city = String(req.body?.city || '').trim().slice(0, 120);
  const province = String(req.body?.province || '').trim().slice(0, 120);
  const postalCode = String(req.body?.postalCode || '').trim().slice(0, 20);
  const deliveryNotes = String(req.body?.deliveryNotes || '').trim().slice(0, 500);
  if (!workId || !Number.isInteger(quantity) || quantity < 1 || quantity > 50) {
    return res.status(400).json({ error: 'Choose between 1 and 50 labels for this artwork.' });
  }
  if (!recipientName || !phone || !addressLine1 || !city || !province || !postalCode) {
    return res.status(400).json({ error: 'Complete the delivery details so we know where to bring your labels.' });
  }

  try {
    const workResult = await query(
      `SELECT w.id, w.title, w.archived_at, a.email AS artist_email
       FROM works w JOIN artists a ON a.id = w.artist_id
       WHERE w.id = $1 AND w.artist_id = $2 LIMIT 1`,
      [workId, req.artist.id]
    );
    if (!workResult.rows.length) return res.status(404).json({ error: 'That artwork could not be found in your studio.' });
    const work = workResult.rows[0];
    if (work.archived_at) return res.status(409).json({ error: 'Restore this artwork before ordering labels for it.' });

    let amountZarCents;
    try {
      amountZarCents = calculateTagOrderTotal({
        unitPriceZarCents: pricing.unitPriceZarCents,
        deliveryZarCents: pricing.deliveryZarCents,
        quantity
      });
    } catch (pricingError) {
      return res.status(400).json({ error: pricingError.message });
    }
    const orderId = `gesso_label_${Date.now()}_${crypto.randomBytes(5).toString('hex')}`;
    const reference = `${orderId}_pay`;
    await query(
      `INSERT INTO gesso_tag_orders (
         id, payment_reference, artist_id, work_id, work_title, quantity,
         unit_price_zar_cents, delivery_zar_cents, amount_zar_cents, artist_email,
         recipient_name, phone, address_line1, address_line2, suburb, city,
         province, postal_code, delivery_notes, status
       ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,'pending')`,
      [orderId, reference, req.artist.id, work.id, work.title || 'Untitled artwork', quantity,
        pricing.unitPriceZarCents, pricing.deliveryZarCents, amountZarCents, work.artist_email,
        recipientName, phone, addressLine1, addressLine2 || null, suburb || null, city,
        province, postalCode, deliveryNotes || null]
    );

    const providerResponse = await fetch('https://api.paystack.co/transaction/initialize', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${process.env.PAYSTACK_SECRET_KEY}`,
        'Content-Type': 'application/json',
        Accept: 'application/json'
      },
      signal: AbortSignal.timeout(15_000),
      body: JSON.stringify({
        reference,
        email: work.artist_email,
        amount: amountZarCents,
        currency: 'ZAR',
        callback_url: `${appUrl(req)}/api/paystack/callback`,
        metadata: {
          platform: 'gesso',
          order_type: 'qr_label',
          tag_order_id: orderId,
          work_id: work.id,
          quantity
        }
      })
    });
    const providerData = await providerResponse.json().catch(() => ({}));
    if (!providerResponse.ok || !providerData.status || !providerData.data?.authorization_url) {
      await query("UPDATE gesso_tag_orders SET status = 'failed', updated_at = NOW() WHERE id = $1", [orderId]);
      return res.status(502).json({ error: providerData.message || 'The label order payment could not be started.' });
    }
    res.set('Cache-Control', 'no-store').json({
      success: true,
      orderId,
      checkoutUrl: providerData.data.authorization_url,
      totalZar: (amountZarCents / 100).toFixed(2)
    });
  } catch (error) {
    console.error('Could not create QR label order:', error.message);
    res.status(500).json({ error: 'Your label order could not be created. Please try again.' });
  }
});

app.get('/api/tag-orders', requireApiAuth, async (req, res) => {
  try {
    const result = await query(
      `SELECT * FROM gesso_tag_orders WHERE artist_id = $1 ORDER BY created_at DESC`,
      [req.artist.id]
    );
    res.set('Cache-Control', 'no-store').json(result.rows.map(tagOrderPublic));
  } catch (error) {
    console.error('Could not load artist label orders:', error.message);
    res.status(500).json({ error: 'Your label orders could not be loaded.' });
  }
});

app.get('/api/admin/tag-orders', requireAdminApi, async (req, res) => {
  try {
    const result = await query(
      `SELECT o.*, a.name AS artist_name
       FROM gesso_tag_orders o
       LEFT JOIN artists a ON a.id = o.artist_id
       ORDER BY o.created_at DESC LIMIT 250`
    );
    res.set('Cache-Control', 'no-store').json(result.rows.map(tagOrderPublic));
  } catch (error) {
    console.error('Could not load admin label orders:', error.message);
    res.status(500).json({ error: 'Label orders could not be loaded.' });
  }
});

app.patch('/api/admin/tag-orders/:id', requireAdminApi, async (req, res) => {
  const status = String(req.body?.status || '');
  const allowed = ['preparing', 'dispatched', 'delivered'];
  if (!allowed.includes(status)) return res.status(400).json({ error: 'Choose a valid fulfilment status.' });
  const trackingNumber = String(req.body?.trackingNumber || '').trim().slice(0, 120);
  const courierNote = String(req.body?.courierNote || '').trim().slice(0, 160);
  try {
    const current = await query('SELECT * FROM gesso_tag_orders WHERE id = $1 LIMIT 1', [req.params.id]);
    if (!current.rows.length) return res.status(404).json({ error: 'Label order not found.' });
    const order = current.rows[0];
    const transitions = { paid: ['preparing'], preparing: ['dispatched'], dispatched: ['delivered'], delivered: [] };
    if (!(transitions[order.status] || []).includes(status)) {
      return res.status(409).json({ error: `This order cannot move from ${order.status} to ${status}.` });
    }
    const updated = await query(
      `UPDATE gesso_tag_orders SET status = $2, tracking_number = COALESCE(NULLIF($3, ''), tracking_number),
       courier_note = COALESCE(NULLIF($4, ''), courier_note),
       dispatched_at = CASE WHEN $2 = 'dispatched' THEN NOW() ELSE dispatched_at END,
       delivered_at = CASE WHEN $2 = 'delivered' THEN NOW() ELSE delivered_at END,
       updated_at = NOW()
       WHERE id = $1 RETURNING *`,
      [req.params.id, status, trackingNumber, courierNote]
    );
    if (resend && updated.rows[0].artist_email && ['dispatched', 'delivered'].includes(status)) {
      const message = status === 'dispatched'
        ? `Your Gesso labels for “${order.work_title}” have been dispatched.${trackingNumber ? ` Tracking: ${trackingNumber}.` : ''} ${courierNote}`
        : `Your Gesso labels for “${order.work_title}” have been marked as delivered. We hope they look beautiful beside your work.`;
      await resend.emails.send({
        from: process.env.RESEND_FROM_EMAIL || 'Gesso <onboarding@resend.dev>',
        to: order.artist_email,
        subject: status === 'dispatched' ? 'Your Gesso labels are on their way' : 'Your Gesso labels have arrived',
        text: message
      }).catch(error => console.error('Label order status saved, but artist email notification failed:', error.message));
    }
    res.set('Cache-Control', 'no-store').json({ success: true, order: tagOrderPublic(updated.rows[0]) });
  } catch (error) {
    console.error('Could not update label order:', error.message);
    res.status(500).json({ error: 'The label order could not be updated.' });
  }
});

app.get('/api/admin/reports', requireAdminApi, async (req, res) => {
  try {
    const result = await query(
      `SELECT r.*, w.title AS work_title FROM content_reports r
       LEFT JOIN works w ON w.id = r.work_id ORDER BY r.created_at DESC LIMIT 200`
    );
    res.set('Cache-Control', 'no-store').json(result.rows);
  } catch (error) {
    console.error('Could not load content reports:', error.message);
    res.status(500).json({ error: 'Content reports could not be loaded.' });
  }
});

app.patch('/api/admin/reports/:id', requireAdminApi, async (req, res) => {
  const status = String(req.body?.status || '');
  if (!['reviewing', 'resolved', 'dismissed', 'open'].includes(status)) return res.status(400).json({ error: 'Choose a valid report status.' });
  try {
    const result = await query(
      `UPDATE content_reports SET status = $2, reviewed_at = CASE WHEN $2 = 'open' THEN NULL ELSE NOW() END
       WHERE id = $1 RETURNING id, status`,
      [req.params.id, status]
    );
    if (!result.rowCount) return res.status(404).json({ error: 'Report not found.' });
    res.json({ success: true, report: result.rows[0] });
  } catch (error) {
    console.error('Could not update report:', error.message);
    res.status(500).json({ error: 'Report status could not be updated.' });
  }
});

app.get('/api/admin/support', requireAdminApi, async (req, res) => {
  try {
    const result = await query('SELECT * FROM support_messages ORDER BY created_at DESC LIMIT 200');
    res.set('Cache-Control', 'no-store').json(result.rows);
  } catch (error) {
    console.error('Could not load support messages:', error.message);
    res.status(500).json({ error: 'Support messages could not be loaded.' });
  }
});

app.patch('/api/admin/support/:id', requireAdminApi, async (req, res) => {
  const status = String(req.body?.status || '');
  if (!['open', 'in_progress', 'resolved'].includes(status)) return res.status(400).json({ error: 'Choose a valid support status.' });
  try {
    const result = await query(
      `UPDATE support_messages SET status = $2, resolved_at = CASE WHEN $2 = 'resolved' THEN NOW() ELSE NULL END
       WHERE id = $1 RETURNING id, status`,
      [req.params.id, status]
    );
    if (!result.rowCount) return res.status(404).json({ error: 'Support message not found.' });
    res.json({ success: true, message: result.rows[0] });
  } catch (error) {
    console.error('Could not update support message:', error.message);
    res.status(500).json({ error: 'Support status could not be updated.' });
  }
});

app.get('/api/admin-data', requireAdminApi, async (req, res) => {
  try {
    const [worksResult, artistsResult, paymentsResult, transactionsResult] = await Promise.all([
      query('SELECT * FROM works ORDER BY id DESC'),
      query('SELECT id, name, email FROM artists ORDER BY name'),
      query(`SELECT
               COALESCE(SUM(amount_zar_cents) FILTER (WHERE status = 'paid'), 0)::BIGINT AS paid_volume_zar_cents,
               COALESCE(SUM(processor_fee_zar_cents) FILTER (WHERE status = 'paid'), 0)::BIGINT AS processor_fee_zar_cents,
               COALESCE(SUM(ROUND(amount_zar_cents * 0.85)) FILTER (WHERE status = 'paid'), 0)::BIGINT AS artist_share_zar_cents,
               COALESCE(SUM(amount_zar_cents - ROUND(amount_zar_cents * 0.85)) FILTER (WHERE status = 'paid'), 0)::BIGINT AS platform_share_zar_cents,
               COUNT(*) FILTER (WHERE status = 'paid')::INTEGER AS paid_transactions,
               COUNT(*) FILTER (WHERE status = 'pending')::INTEGER AS pending_transactions,
               COUNT(*) FILTER (WHERE status IN ('failed', 'initialization_failed'))::INTEGER AS failed_transactions
             FROM gesso_payments`),
      query(`SELECT
               p.reference,
               p.work_id,
               p.artist_id,
               p.amount_zar_cents,
               p.processor_fee_zar_cents,
               p.status,
               p.created_at,
               p.paid_at,
               COALESCE(a.name, 'Independent artist') AS artist_name,
               COALESCE(w.title, 'Artwork no longer available') AS work_title
             FROM gesso_payments p
             LEFT JOIN artists a ON a.id = p.artist_id
             LEFT JOIN works w ON w.id = p.work_id
             ORDER BY COALESCE(p.paid_at, p.created_at) DESC
             LIMIT 25`)
    ]);
    const paymentStats = paymentsResult.rows[0] || {};
    const totalUnlocks = Number(paymentStats.paid_transactions || 0);
    const paidVolumeZar = Number(paymentStats.paid_volume_zar_cents || 0) / 100;
    const processorFeesZar = Number(paymentStats.processor_fee_zar_cents || 0) / 100;
    res.set('Cache-Control', 'no-store');
    res.json({
      stats: {
        totalArtists: artistsResult.rows.length,
        totalWorks: worksResult.rows.length,
        totalUnlocks,
        paidVolumeZar,
        processorFeesZar,
        paidTransactions: totalUnlocks,
        pendingTransactions: Number(paymentStats.pending_transactions || 0),
        failedTransactions: Number(paymentStats.failed_transactions || 0),
        platformShareBeforeFeesZar: Number(paymentStats.platform_share_zar_cents || 0) / 100,
        artistShareBeforeFeesZar: Number(paymentStats.artist_share_zar_cents || 0) / 100
      },
      artists: artistsResult.rows,
      works: worksResult.rows,
      transactions: transactionsResult.rows.map(payment => ({
        reference: payment.reference,
        workId: payment.work_id,
        artistId: payment.artist_id,
        amountZar: Number(payment.amount_zar_cents || 0) / 100,
        processorFeeZar: payment.processor_fee_zar_cents === null ? null : Number(payment.processor_fee_zar_cents) / 100,
        status: payment.status,
        createdAt: payment.created_at,
        paidAt: payment.paid_at,
        artistName: payment.artist_name,
        workTitle: payment.work_title
      }))
    });
  } catch (error) {
    console.error('Could not load admin data:', error.message);
    res.status(500).json({ error: 'Platform data could not be loaded.' });
  }
});

app.use((error, req, res, next) => {
  if (res.headersSent) return next(error);
  const status = Number(error.status) || 500;
  if (status >= 500) console.error('Unhandled request error:', error.message);
  return res.status(status).json({ error: status === 415 ? error.message : 'The request could not be processed.' });
});

initDB()
  .then(() => app.listen(PORT, () => console.log(`Gesso running on port ${PORT}`)))
  .catch(error => {
    console.error('Gesso could not start:', error);
    process.exit(1);
  });
