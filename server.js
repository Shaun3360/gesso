const express = require('express');
const path = require('path');
const multer = require('multer');
const cookieParser = require('cookie-parser');
const crypto = require('crypto');
require('dotenv').config();

const { Resend } = require('resend');
const { createClient } = require('@supabase/supabase-js');
const { Pool } = require('pg');
const { verifyPaystackWebhookSignature } = require('./lib/paystack-webhook');

const app = express();
const PORT = process.env.PORT || 3000;
const STORAGE_BUCKET = 'artwork-media';
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || '';
const PAYSTACK_WEBHOOK_SECRET = process.env.PAYSTACK_WEBHOOK_SECRET || '';
const PAYSTACK_WEBHOOK_SECRET_PREVIOUS = process.env.PAYSTACK_WEBHOOK_SECRET_PREVIOUS || '';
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

    CREATE INDEX IF NOT EXISTS idx_works_active_id ON works (id DESC) WHERE archived_at IS NULL;
    CREATE INDEX IF NOT EXISTS idx_payments_work_status ON gesso_payments (work_id, status);
    CREATE INDEX IF NOT EXISTS idx_payments_artist_status ON gesso_payments (artist_id, status);
    CREATE INDEX IF NOT EXISTS idx_payments_paid_at ON gesso_payments (paid_at DESC) WHERE status = 'paid';
    CREATE INDEX IF NOT EXISTS idx_collector_access_work_expiry ON collector_access (work_id, expires_at);
  `);

  console.log('PostgreSQL tables and Gesso migrations are ready.');
}

// Media objects are stored by path. Signed URLs are issued only to the intended view.
const storage = multer.memoryStorage();
const upload = multer({
  storage,
  limits: { fileSize: 50 * 1024 * 1024, files: 8 },
  fileFilter: (req, file, callback) => {
    const allowed = {
      coverImage: file.mimetype.startsWith('image/') && file.mimetype !== 'image/svg+xml',
      profileImage: file.mimetype.startsWith('image/') && file.mimetype !== 'image/svg+xml',
      sketches: file.mimetype.startsWith('image/') && file.mimetype !== 'image/svg+xml',
      audio: file.mimetype.startsWith('audio/'),
      moodAudio: file.mimetype.startsWith('audio/'),
      video: file.mimetype.startsWith('video/')
    };
    if (allowed[file.fieldname]) return callback(null, true);
    const error = new Error(`The file type for ${file.fieldname} is not supported.`);
    error.status = 415;
    callback(error);
  }
});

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
  if (!supabase || !objectPath) return /^https?:\/\//i.test(value) ? value : null;

  const { data, error } = await supabase.storage.from(STORAGE_BUCKET).createSignedUrl(objectPath, expiresIn);
  if (error) {
    console.error('Could not create a signed media URL:', error.message);
    return /^https?:\/\//i.test(value) ? value : null;
  }
  return data?.signedUrl || null;
}

async function uploadToSupabase(file) {
  if (!file) return null;
  if (!supabase) throw new Error('Supabase storage is not configured.');

  const fileExt = path.extname(file.originalname || '').toLowerCase();
  const fileName = `${Date.now()}-${crypto.randomBytes(6).toString('hex')}${fileExt}`;
  const filePath = `${file.fieldname}/${fileName}`;
  const { error } = await supabase.storage.from(STORAGE_BUCKET).upload(filePath, file.buffer, {
    contentType: file.mimetype,
    upsert: false
  });
  if (error) throw error;
  return filePath;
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
    const link = `${appUrl(req)}/api/auth/verify?token=${encodeURIComponent(token)}`;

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

app.get('/api/auth/verify', async (req, res) => {
  const token = typeof req.query.token === 'string' ? req.query.token : '';
  if (!token) return res.redirect('/login.html?signin=invalid');

  try {
    const tokenResult = await query(
      'SELECT email FROM artist_login_tokens WHERE token_hash = $1 AND expires_at > NOW() LIMIT 1',
      [sha256(token)]
    );
    if (!tokenResult.rows.length) return res.redirect('/login.html?signin=expired');

    const email = tokenResult.rows[0].email;
    await query('DELETE FROM artist_login_tokens WHERE token_hash = $1', [sha256(token)]);
    const artistResult = await query('SELECT id FROM artists WHERE email = $1', [email]);
    if (!artistResult.rows.length) return res.redirect('/login.html?signin=invalid');

    const sessionToken = crypto.randomBytes(32).toString('hex');
    await query(
      'INSERT INTO artist_sessions (token_hash, artist_id, expires_at) VALUES ($1, $2, NOW() + INTERVAL \'30 days\')',
      [sha256(sessionToken), artistResult.rows[0].id]
    );
    res.cookie('artist_session', sessionToken, secureCookieOptions(30 * 24 * 60 * 60 * 1000));
    return res.redirect('/dashboard.html');
  } catch (error) {
    console.error('Artist sign-in verification failed:', error.message);
    return res.redirect('/login.html?signin=error');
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
app.get('/admin-dashboard.html', requireAdmin, (req, res) => res.sendFile(path.join(__dirname, 'public', 'admin-dashboard.html')));
app.get('/', (req, res) => {
  // Keep previously printed QR/NFC links working: older versions used /?id=... .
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

app.post('/api/profile', requireApiAuth, upload.single('profileImage'), async (req, res) => {
  try {
    let newProfilePath = req.artist.profile_image_url;
    if (req.file) newProfilePath = await uploadToSupabase(req.file);
    const result = await query(
      `UPDATE artists SET name = $1, bio = $2, profile_image_url = $3
       WHERE id = $4 RETURNING id, email, name, bio, profile_image_url`,
      [req.body.name || req.artist.name, req.body.bio ?? req.artist.bio, newProfilePath, req.artist.id]
    );
    const updated = result.rows[0];
    res.json({
      success: true,
      id: updated.id,
      email: updated.email,
      name: updated.name,
      bio: updated.bio,
      profileImageUrl: await signedMediaUrl(updated.profile_image_url)
    });
  } catch (error) {
    console.error('Profile update failed:', error.message);
    res.status(500).json({ error: 'Profile could not be updated.' });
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

const uploadFields = upload.fields([
  { name: 'audio', maxCount: 1 },
  { name: 'sketches', maxCount: 3 },
  { name: 'moodAudio', maxCount: 1 },
  { name: 'video', maxCount: 1 },
  { name: 'coverImage', maxCount: 1 }
]);

function parseSketchCaptionSlots(rawValue) {
  try {
    const parsed = typeof rawValue === 'string' ? JSON.parse(rawValue) : [];
    if (!Array.isArray(parsed)) return ['', '', ''];
    return Array.from({ length: 3 }, (_, index) => typeof parsed[index] === 'string' ? parsed[index].trim().slice(0, 280) : '');
  } catch (_) {
    return ['', '', ''];
  }
}

app.post('/api/works', requireApiAuth, uploadFields, async (req, res) => {
  try {
    const uploadedSketches = req.files?.sketches || [];
    const captionSlots = parseSketchCaptionSlots(req.body.sketchCaptions);
    const sketchUrls = [];
    const sketchCaptions = [];
    let uploadIndex = 0;

    if (req.body.sketchPlan) {
      let plan;
      try { plan = JSON.parse(req.body.sketchPlan); } catch (_) { plan = null; }
      if (!Array.isArray(plan) || plan.length !== 3) {
        return res.status(400).json({ error: 'The process-image selection is invalid.' });
      }
      for (let slotIndex = 0; slotIndex < plan.length; slotIndex += 1) {
        if (plan[slotIndex] === 'new') {
          const file = uploadedSketches[uploadIndex++];
          if (file) {
            sketchUrls.push(await uploadToSupabase(file));
            sketchCaptions.push(captionSlots[slotIndex]);
          }
        }
      }
      if (uploadIndex !== uploadedSketches.length) {
        return res.status(400).json({ error: 'The process-image selection did not match the uploaded files.' });
      }
    } else {
      for (let index = 0; index < uploadedSketches.length; index += 1) {
        sketchUrls.push(await uploadToSupabase(uploadedSketches[index]));
        sketchCaptions.push(captionSlots[index]);
      }
    }

    const newWork = {
      id: Date.now().toString(),
      artist_id: req.artist.id,
      title: String(req.body.title || '').trim(),
      medium: String(req.body.medium || '').trim(),
      price: Math.max(1, Number.parseInt(req.body.price, 10) || 3),
      color: 'linear-gradient(45deg, #e8e4dc, #f5f3ef)',
      audio_url: req.files?.audio?.[0] ? await uploadToSupabase(req.files.audio[0]) : null,
      sketch_urls: sketchUrls,
      sketch_captions: sketchCaptions,
      mood_audio_url: req.files?.moodAudio?.[0] ? await uploadToSupabase(req.files.moodAudio[0]) : null,
      video_url: req.files?.video?.[0] ? await uploadToSupabase(req.files.video[0]) : null,
      cover_image_url: req.files?.coverImage?.[0] ? await uploadToSupabase(req.files.coverImage[0]) : null
    };

    if (!newWork.title) return res.status(400).json({ error: 'Artwork title is required.' });
    await query(
      `INSERT INTO works (id, artist_id, title, medium, price, color, audio_url, sketch_urls, sketch_captions, mood_audio_url, video_url, cover_image_url)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)`,
      [newWork.id, newWork.artist_id, newWork.title, newWork.medium, newWork.price, newWork.color, newWork.audio_url, newWork.sketch_urls, JSON.stringify(newWork.sketch_captions), newWork.mood_audio_url, newWork.video_url, newWork.cover_image_url]
    );
    res.status(201).json(await toPrivateWork(newWork));
  } catch (error) {
    console.error('Artwork creation failed:', error.message);
    res.status(500).json({ error: 'Artwork could not be published.' });
  }
});

app.post('/api/works/:id/edit', requireApiAuth, uploadFields, async (req, res) => {
  try {
    const result = await query('SELECT * FROM works WHERE id = $1 AND artist_id = $2 LIMIT 1', [req.params.id, req.artist.id]);
    if (!result.rows.length) return res.status(404).json({ error: 'Artwork not found.' });
    const work = result.rows[0];

    let coverPath = work.cover_image_url;
    let audioPath = work.audio_url;
    let sketchPaths = Array.isArray(work.sketch_urls) ? work.sketch_urls : [];
    let sketchCaptions = normalizeSketchCaptions(work.sketch_captions);
    let moodPath = work.mood_audio_url;
    let videoPath = work.video_url;

    if (req.files?.coverImage?.[0]) coverPath = await uploadToSupabase(req.files.coverImage[0]);
    if (req.files?.audio?.[0]) audioPath = await uploadToSupabase(req.files.audio[0]);
    if (req.body.sketchPlan) {
      let plan;
      try { plan = JSON.parse(req.body.sketchPlan); } catch (_) { plan = null; }
      if (!Array.isArray(plan) || plan.length !== 3) {
        return res.status(400).json({ error: 'The process-image selection is invalid.' });
      }
      const uploaded = req.files?.sketches || [];
      const captionSlots = parseSketchCaptionSlots(req.body.sketchCaptions);
      let uploadedIndex = 0;
      const existingPaths = new Set(sketchPaths.map(value => storagePathFromValue(value) || value).filter(Boolean));
      sketchPaths = [];
      sketchCaptions = [];
      for (let slotIndex = 0; slotIndex < plan.length; slotIndex += 1) {
        const item = plan[slotIndex];
        if (item === 'new') {
          const file = uploaded[uploadedIndex++];
          if (file) {
            sketchPaths.push(await uploadToSupabase(file));
            sketchCaptions.push(captionSlots[slotIndex]);
          }
        } else if (typeof item === 'string' && item) {
          const objectPath = storagePathFromValue(item) || item;
          if (existingPaths.has(objectPath)) {
            sketchPaths.push(objectPath);
            sketchCaptions.push(captionSlots[slotIndex]);
          }
        }
      }
      if (uploadedIndex !== uploaded.length) {
        return res.status(400).json({ error: 'The process-image selection did not match the uploaded files.' });
      }
    } else if (req.files?.sketches?.length) {
      const captionSlots = parseSketchCaptionSlots(req.body.sketchCaptions);
      sketchPaths = [];
      sketchCaptions = [];
      for (const [index, file] of req.files.sketches.slice(0, 3).entries()) {
        sketchPaths.push(await uploadToSupabase(file));
        sketchCaptions.push(captionSlots[index]);
      }
    }
    sketchPaths = sketchPaths.slice(0, 3);
    sketchCaptions = sketchPaths.map((_, index) => String(sketchCaptions[index] || '').trim().slice(0, 280));
    if (req.files?.moodAudio?.[0]) moodPath = await uploadToSupabase(req.files.moodAudio[0]);
    if (req.files?.video?.[0]) videoPath = await uploadToSupabase(req.files.video[0]);

    const updated = await query(
      `UPDATE works SET title = $1, medium = $2, price = $3, cover_image_url = $4,
       audio_url = $5, sketch_urls = $6, sketch_captions = $7::jsonb, mood_audio_url = $8, video_url = $9
       WHERE id = $10 AND artist_id = $11 RETURNING *`,
      [
        String(req.body.title || work.title).trim(),
        String(req.body.medium || work.medium).trim(),
        Math.max(1, Number.parseInt(req.body.price, 10) || Number(work.price) || 3),
        coverPath, audioPath, sketchPaths, JSON.stringify(sketchCaptions), moodPath, videoPath, req.params.id, req.artist.id
      ]
    );
    res.json({ success: true, work: await toPrivateWork(updated.rows[0]) });
  } catch (error) {
    console.error('Artwork update failed:', {
      message: error.message,
      code: error.code || null,
      detail: error.detail || null,
      hint: error.hint || null,
      schema: error.schema || null,
      table: error.table || null,
      column: error.column || null,
      constraint: error.constraint || null,
      statusCode: error.statusCode || null,
      stack: process.env.NODE_ENV === 'development' ? error.stack : undefined
    });
    res.status(500).json({ error: 'Artwork could not be updated. Your existing artwork has not been intentionally removed.' });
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
  if (!process.env.PAYSTACK_SECRET_KEY || !process.env.PAYSTACK_SECRET_KEY.startsWith('sk_')) {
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
  return { valid: Boolean(valid), transaction };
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
      await query(
        `UPDATE gesso_payments SET status = 'failed'
         WHERE reference = $1 AND status = 'pending'`,
        [reference]
      );
      return res.sendStatus(200);
    }

    if (event !== 'charge.success') return res.sendStatus(200);

    const result = await query('SELECT * FROM gesso_payments WHERE reference = $1 LIMIT 1', [reference]);
    if (!result.rows.length) {
      console.warn('Paystack sent a successful charge for an unknown Gesso reference:', reference);
      return res.sendStatus(200);
    }
    const { valid, transaction } = await verifyPaystackTransaction(reference, result.rows[0]);
    if (!valid) {
      console.warn('Paystack charge.success did not match its Gesso payment record:', reference);
      return res.sendStatus(200);
    }
    await markPaymentAsPaid(reference, transaction);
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
  // Paystack normally sends `reference`; accept `trxref` as a compatibility
  // fallback and tolerate duplicate query keys from older checkout sessions.
  const references = queryStringValues(req.query.reference);
  const trxrefs = queryStringValues(req.query.trxref);
  const reference = references.at(-1) || trxrefs.at(-1) || '';

  if (!reference) {
    console.warn('Paystack callback arrived without a transaction reference. Query keys:', Object.keys(req.query));
    return res.redirect('/?payment=missing-reference');
  }

  try {
    const paymentResult = await query('SELECT * FROM gesso_payments WHERE reference = $1 LIMIT 1', [reference]);
    if (!paymentResult.rows.length) return res.redirect('/?payment=not-found');
    const payment = paymentResult.rows[0];
    const { valid, transaction } = await verifyPaystackTransaction(reference, payment);

    if (!valid) {
      await query('UPDATE gesso_payments SET status = $1 WHERE reference = $2 AND status = $3', ['failed', reference, 'pending']);
      return res.redirect(`/index.html?id=${encodeURIComponent(payment.work_id)}&payment=failed`);
    }

    await markPaymentAsPaid(reference, transaction);
    const accessToken = crypto.randomBytes(32).toString('hex');
    await query(
      `INSERT INTO collector_access (token_hash, work_id, payment_reference, expires_at)
       VALUES ($1, $2, $3, NOW() + INTERVAL '365 days')`,
      [sha256(accessToken), payment.work_id, reference]
    );
    res.cookie(`gesso_art_${payment.work_id}`, accessToken, secureCookieOptions(365 * 24 * 60 * 60 * 1000));
    return res.redirect(`/art.html?id=${encodeURIComponent(payment.work_id)}&owned=true`);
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

    const rawFavouriteIds = Array.isArray(req.body.favouriteIds) ? req.body.favouriteIds : [];
    const favouriteIds = [...new Set(rawFavouriteIds.map(String).filter(validId))].slice(0, 100);

    const rawNotes = req.body.notes && typeof req.body.notes === 'object' && !Array.isArray(req.body.notes) ? req.body.notes : {};
    const notes = Object.fromEntries(Object.entries(rawNotes).slice(0, 100).flatMap(([id, value]) => {
      if (!validId(id) || typeof value !== 'string') return [];
      const note = value.trim().slice(0, 500);
      return note ? [[String(id), note]] : [];
    }));

    const rawTrailMemories = req.body.trailMemories && typeof req.body.trailMemories === 'object' && !Array.isArray(req.body.trailMemories) ? req.body.trailMemories : {};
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
    const mergedFavourites = [
      ...existingFavourites.filter(id => !verifiedSet.has(id)),
      ...favouriteIds
    ];
    const mergedNotes = { ...(existing.notes || {}) };
    const mergedTrailMemories = { ...(existing.trail_memories || {}) };

    for (const id of verifiedSet) {
      if (Object.prototype.hasOwnProperty.call(notes, id)) mergedNotes[id] = notes[id];
      else delete mergedNotes[id];
      if (Object.prototype.hasOwnProperty.call(trailMemories, id)) mergedTrailMemories[id] = trailMemories[id];
      else delete mergedTrailMemories[id];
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
  const favouriteIds = Array.isArray(req.body.favouriteIds) ? [...new Set(req.body.favouriteIds.map(String))].slice(0, 100) : [];
  const rawNotes = req.body.notes && typeof req.body.notes === 'object' && !Array.isArray(req.body.notes) ? req.body.notes : {};
  const notes = Object.fromEntries(Object.entries(rawNotes).slice(0, 100).flatMap(([id, value]) => {
    if (typeof value !== 'string' || !/^[a-zA-Z0-9_-]{1,80}$/.test(String(id))) return [];
    const note = value.trim().slice(0, 500);
    return note ? [[String(id), note]] : [];
  }));
  const rawTrailMemories = req.body.trailMemories && typeof req.body.trailMemories === 'object' && !Array.isArray(req.body.trailMemories) ? req.body.trailMemories : {};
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
    const mergedFavourites = [
      ...existingFavourites.filter(id => !verifiedSet.has(id)),
      ...favouriteIds.map(String).filter(id => verifiedSet.has(id) && mergedIds.includes(id))
    ];
    const mergedNotes = { ...existingNotes };
    for (const id of verifiedSet) {
      if (Object.prototype.hasOwnProperty.call(notes, id)) mergedNotes[id] = notes[id];
      else delete mergedNotes[id];
    }
    const mergedTrailMemories = { ...existingTrailMemories };
    for (const id of verifiedSet) {
      if (Object.prototype.hasOwnProperty.call(trailMemories, id)) mergedTrailMemories[id] = trailMemories[id];
      else delete mergedTrailMemories[id];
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
    const magicLink = `${appUrl(req)}/collection.html?token=${encodeURIComponent(token)}`;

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

app.get('/api/recover-collection', async (req, res) => {
  const token = typeof req.query.token === 'string' ? req.query.token : '';
  if (!token) return res.status(400).json({ error: 'A private collection link is required.' });

  try {
    const linkResult = await query(
      `SELECT email FROM collector_magic_links
       WHERE token_hash = $1 AND expires_at > NOW() LIMIT 1`,
      [sha256(token)]
    );
    if (!linkResult.rows.length) return res.status(410).json({ error: 'This collection link has expired. Request a fresh one.' });

    const email = linkResult.rows[0].email;
    await query('DELETE FROM collector_magic_links WHERE token_hash = $1', [sha256(token)]);
    const collectorResult = await query(
      'SELECT unlocked_ids, favourite_ids, notes, trail_memories FROM collectors WHERE email = $1 LIMIT 1',
      [email]
    );
    if (!collectorResult.rows.length) return res.status(404).json({ error: 'No saved collection was found.' });

    const sessionToken = crypto.randomBytes(32).toString('hex');
    await query(
      'INSERT INTO collector_sessions (token_hash, email, expires_at) VALUES ($1, $2, NOW() + INTERVAL \'30 days\')',
      [sha256(sessionToken), email]
    );
    res.cookie('gesso_collector_session', sessionToken, secureCookieOptions(30 * 24 * 60 * 60 * 1000));
    res.set('Cache-Control', 'no-store');
    res.json({
      success: true,
      email,
      unlockedIds: collectorResult.rows[0].unlocked_ids || [],
      favouriteIds: collectorResult.rows[0].favourite_ids || [],
      notes: collectorResult.rows[0].notes || {},
      trailMemories: collectorResult.rows[0].trail_memories || {}
    });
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

app.post('/api/report/:id', (req, res) => {
  console.log(`ARTWORK REPORT: ${req.params.id}; reason: ${String(req.body.reason || 'not provided').slice(0, 500)}`);
  res.json({ success: true });
});

app.post('/api/order-tags', requireApiAuth, (req, res) => {
  console.log(`Tag order request from artist ${req.artist.id}: ${String(req.body.quantity || '')} packs`);
  res.status(501).json({ error: 'Tag ordering is not connected to fulfilment yet. No order or payment was placed.' });
});

function csvCell(value) {
  let text = value === null || value === undefined ? '' : String(value);
  if (/^[\u0000-\u0020]*[=+@\-]/.test(text)) text = `'${text}`;
  return `"${text.replace(/"/g, '""')}"`;
}

app.get('/api/admin-reconciliation.csv', requireAdminApi, async (req, res) => {
  try {
    const result = await query(
      `SELECT p.reference, p.paid_at, p.amount_zar_cents, p.processor_fee_zar_cents,
              COALESCE(w.title, 'Artwork no longer available') AS work_title,
              COALESCE(a.name, 'Independent artist') AS artist_name
       FROM gesso_payments p
       LEFT JOIN works w ON w.id = p.work_id
       LEFT JOIN artists a ON a.id = p.artist_id
       WHERE p.status = 'paid'
       ORDER BY p.paid_at ASC, p.reference ASC`
    );

    const headers = [
      'Payment reference',
      'Recorded paid at (UTC)',
      'Artwork',
      'Artist',
      'Gross paid (ZAR)',
      'Processor fee (ZAR)',
      'Artist share 85% before fees (ZAR)',
      'Gesso share 15% before fees (ZAR)'
    ];
    const lines = [headers.map(csvCell).join(',')];
    for (const payment of result.rows) {
      const grossCents = Math.max(0, Number(payment.amount_zar_cents) || 0);
      const artistShareCents = Math.floor((grossCents * 85 + 50) / 100);
      const gessoShareCents = grossCents - artistShareCents;
      const feeCents = payment.processor_fee_zar_cents === null ? '' : (Number(payment.processor_fee_zar_cents) / 100).toFixed(2);
      lines.push([
        payment.reference,
        payment.paid_at ? new Date(payment.paid_at).toISOString() : '',
        payment.work_title,
        payment.artist_name,
        (grossCents / 100).toFixed(2),
        feeCents,
        (artistShareCents / 100).toFixed(2),
        (gessoShareCents / 100).toFixed(2)
      ].map(csvCell).join(','));
    }

    const dateStamp = new Date().toISOString().slice(0, 10);
    res.set({
      'Content-Type': 'text/csv; charset=utf-8',
      'Content-Disposition': `attachment; filename="gesso-paid-ledger-${dateStamp}.csv"`,
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff'
    });
    res.send(`\uFEFF${lines.join('\r\n')}`);
  } catch (error) {
    console.error('Could not export payment reconciliation:', error.message);
    res.status(500).json({ error: 'The paid payment ledger could not be exported.' });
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
  if (error instanceof multer.MulterError) {
    return res.status(400).json({ error: 'The upload could not be processed. Check the file size and number of files.' });
  }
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
