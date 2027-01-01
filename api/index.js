require('dotenv').config();
const dns = require('dns');
const crypto = require('crypto');
try {
  dns.setDefaultResultOrder('ipv4first');
} catch (e) {}

const express = require('express');
const mongoose = require('mongoose');
const session = require('express-session');
const passport = require('passport');
const { Strategy: LocalStrategy } = require('passport-local');
const bcrypt = require('bcryptjs');
const path = require('path');

const Badge = require('../models/Badge');
const Challenge = require('../models/Challenge');
const User = require('../models/User');
const TrackedCard = require('../models/TrackedCard');
const DisplayBadge = require('../models/DisplayBadge');
const TodoItem = require('../models/TodoItem');
const Session = require('../models/Session');
const AppConfig = require('../models/AppConfig');

const app = express();
const PORT = Number(process.env.PORT) || 3000;
const SESSION_COOKIE_NAME = 'awc.sid';
const SESSION_MAX_AGE_MS = 1000 * 60 * 60 * 24 * 365; // 365 days
const EPHEMERAL_FALLBACK_SECRET = crypto.randomBytes(32).toString('hex');

mongoose.set('bufferCommands', false);

app.set('trust proxy', 1);
app.disable('x-powered-by');
app.use(express.json({ limit: '2mb' }));

app.set('view engine', 'pug');
app.set('views', path.join(process.cwd(), 'views'));
app.use(express.static(path.join(process.cwd(), 'public')));

// -------------------------------------------------------------
// Helpers: Input Validation, URL Sanitization, Safe JSON
// -------------------------------------------------------------
function sanitizeUrl(value) {
  if (typeof value !== 'string') return '';
  const trimmed = value.trim();
  if (!trimmed) return '';
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
      return parsed.toString();
    }
    return '';
  } catch (e) {
    return '';
  }
}

function sanitizeText(value, maxLen = 500) {
  if (typeof value !== 'string') return '';
  return value.trim().slice(0, maxLen);
}

function normalizeMediaType(value) {
  return String(value || 'anime').toLowerCase() === 'manga' ? 'manga' : 'anime';
}

const VALID_STATUSES = new Set(['planned', 'planning', 'construction', 'in progress', 'reviewing']);
function normalizeStatus(value) {
  const s = typeof value === 'string' ? value.toLowerCase().trim() : 'planned';
  return VALID_STATUSES.has(s) ? s : 'planned';
}

function validateUsername(value) {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (trimmed.length < 2 || trimmed.length > 32) return null;
  if (!/^[A-Za-z0-9_.-]+$/.test(trimmed)) return null;
  return trimmed;
}

function isSafeAwcUsername(value) {
  return typeof value === 'string' && /^[A-Za-z0-9_-]{1,50}$/.test(value);
}

function safeJsonForScript(obj) {
  return JSON.stringify(obj)
    .replace(/</g, '\\u003c')
    .replace(/>/g, '\\u003e')
    .replace(/&/g, '\\u0026')
    .replace(/'/g, '\\u0027')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029');
}

function sanitizeUser(user) {
  if (!user) return null;
  return {
    id: String(user._id),
    username: user.username
  };
}

function isHttpsRequest(req) {
  const proto = req.headers['x-forwarded-proto'];
  if (typeof proto === 'string') {
    return proto.split(',')[0].trim().toLowerCase() === 'https';
  }
  return Boolean(req.secure);
}

// Per-user async write queue so rapid auto-sync calls never interleave
const userWriteLocks = new Map();
function runWithUserLock(userId, task) {
  const key = String(userId);
  const previous = userWriteLocks.get(key) || Promise.resolve();
  const next = previous.catch(() => {}).then(task);
  userWriteLocks.set(key, next.finally(() => {
    if (userWriteLocks.get(key) === next) {
      userWriteLocks.delete(key);
    }
  }));
  return next;
}

// -------------------------------------------------------------
// Serverless-Aware Cached MongoDB Connection (No Offline Fallback)
// -------------------------------------------------------------
let cached = global.mongoose;
if (!cached) {
  cached = global.mongoose = { conn: null, promise: null };
}

async function connectToDatabase() {
  if (cached.conn && mongoose.connection.readyState === 1) {
    return cached.conn;
  }

  const mongoUri = process.env.MONGODB_URI || process.env.MONGO_URI;
  if (!mongoUri) {
    throw new Error('No MONGODB_URI or MONGO_URI specified in environment variables.');
  }

  if (!cached.promise) {
    cached.promise = mongoose.connect(mongoUri, {
      serverSelectionTimeoutMS: 8000,
      bufferCommands: false
    }).then((m) => {
      console.log(`✓ Connected to MongoDB! (Database: "${m.connection.name}")`);
      return m;
    }).catch((err) => {
      cached.promise = null;
      throw err;
    });
  }

  cached.conn = await cached.promise;
  return cached.conn;
}

const ensureDbConnected = async (req, res, next) => {
  try {
    await connectToDatabase();
    next();
  } catch (err) {
    console.error('✗ MongoDB Connection Error:', err.message);
    return res.status(503).json({ error: `MongoDB connection error: ${err.message}` });
  }
};

// -------------------------------------------------------------
// MongoDB-Backed Session Store (works with express-session + Mongoose)
// -------------------------------------------------------------
class MongoSessionStore extends session.Store {
  get(sid, callback) {
    connectToDatabase()
      .then(() => Session.findOne({ sid, expiresAt: { $gt: new Date() } }).lean())
      .then((doc) => {
        if (!doc) return callback(null, null);
        try {
          callback(null, JSON.parse(doc.data));
        } catch (e) {
          callback(e);
        }
      })
      .catch((err) => callback(err));
  }

  set(sid, sess, callback) {
    const expiresAt = sess.cookie && sess.cookie.expires
      ? new Date(sess.cookie.expires)
      : new Date(Date.now() + SESSION_MAX_AGE_MS);
    connectToDatabase()
      .then(() => Session.findOneAndUpdate(
        { sid },
        { sid, data: JSON.stringify(sess), expiresAt },
        { upsert: true, returnDocument: 'after' }
      ))
      .then(() => callback(null))
      .catch((err) => callback(err));
  }

  destroy(sid, callback) {
    connectToDatabase()
      .then(() => Session.deleteOne({ sid }))
      .then(() => callback(null))
      .catch((err) => callback(err));
  }

  touch(sid, sess, callback) {
    const expiresAt = sess.cookie && sess.cookie.expires
      ? new Date(sess.cookie.expires)
      : new Date(Date.now() + SESSION_MAX_AGE_MS);
    connectToDatabase()
      .then(() => Session.updateOne({ sid }, { $set: { expiresAt } }))
      .then(() => callback(null))
      .catch((err) => callback(err));
  }
}

// Add Partitioned attribute when Secure cookie is emitted (for embedded HTTPS iframes)
app.use((req, res, next) => {
  const originalSetHeader = res.setHeader.bind(res);
  res.setHeader = function patchedSetHeader(name, value) {
    if (String(name).toLowerCase() === 'set-cookie') {
      const cookies = Array.isArray(value) ? value : [value];
      const updated = cookies.map((c) => {
        if (typeof c === 'string' && /;\s*Secure\b/i.test(c) && !/;\s*Partitioned\b/i.test(c)) {
          return `${c}; Partitioned`;
        }
        return c;
      });
      return originalSetHeader(name, Array.isArray(value) ? updated : updated[0]);
    }
    return originalSetHeader(name, value);
  };
  next();
});

const sessionStore = new MongoSessionStore();
let cachedSessionSecret = process.env.SESSION_SECRET || null;
let cachedSessionMiddleware = null;
let sessionInitPromise = null;

function applySessionCookieFlags(req) {
  if (!req.session || !req.session.cookie) return;
  if (isHttpsRequest(req)) {
    req.session.cookie.secure = true;
    req.session.cookie.sameSite = 'none';
  } else {
    req.session.cookie.secure = false;
    req.session.cookie.sameSite = 'lax';
  }
  req.session.cookie.httpOnly = true;
  req.session.cookie.maxAge = SESSION_MAX_AGE_MS;
}

function buildSessionMiddleware(secret) {
  return session({
    name: SESSION_COOKIE_NAME,
    secret,
    resave: false,
    rolling: true,
    saveUninitialized: false,
    store: sessionStore,
    cookie: {
      httpOnly: true,
      sameSite: 'lax',
      secure: false,
      maxAge: SESSION_MAX_AGE_MS
    }
  });
}

async function resolveSessionMiddleware() {
  if (cachedSessionMiddleware && cachedSessionSecret) {
    return cachedSessionMiddleware;
  }
  if (process.env.SESSION_SECRET) {
    cachedSessionSecret = process.env.SESSION_SECRET;
    cachedSessionMiddleware = buildSessionMiddleware(cachedSessionSecret);
    return cachedSessionMiddleware;
  }
  if (!sessionInitPromise) {
    sessionInitPromise = (async () => {
      try {
        await connectToDatabase();
        const generated = crypto.randomBytes(32).toString('hex');
        const doc = await AppConfig.findOneAndUpdate(
          { key: 'session_secret' },
          { $setOnInsert: { key: 'session_secret', value: generated } },
          { upsert: true, returnDocument: 'after' }
        ).lean();
        cachedSessionSecret = (doc && doc.value) ? doc.value : generated;
        cachedSessionMiddleware = buildSessionMiddleware(cachedSessionSecret);
        return cachedSessionMiddleware;
      } catch (err) {
        sessionInitPromise = null;
        return buildSessionMiddleware(EPHEMERAL_FALLBACK_SECRET);
      }
    })();
  }
  return sessionInitPromise;
}

app.use(async (req, res, next) => {
  try {
    const mw = await resolveSessionMiddleware();
    mw(req, res, (err) => {
      if (err) {
        console.warn('Session middleware error:', err.message);
        return next();
      }
      applySessionCookieFlags(req);
      next();
    });
  } catch (err) {
    console.warn('Session initialization error:', err.message);
    next();
  }
});

// -------------------------------------------------------------
// Passport.js (passport-local) Authentication
// -------------------------------------------------------------
passport.use(new LocalStrategy(
  { usernameField: 'username', passwordField: 'password' },
  async (username, password, done) => {
    try {
      if (typeof username !== 'string' || typeof password !== 'string') {
        return done(null, false, { message: 'Invalid username or password.' });
      }
      const cleanUser = username.trim().toLowerCase();
      if (!cleanUser || !password) {
        return done(null, false, { message: 'Please provide both username and password.' });
      }

      await connectToDatabase();
      const user = await User.findOne({ usernameLower: cleanUser }).select('+passwordHash');
      if (!user) {
        return done(null, false, { message: 'Invalid username or password.' });
      }

      const match = await bcrypt.compare(password, user.passwordHash);
      if (!match) {
        return done(null, false, { message: 'Invalid username or password.' });
      }

      return done(null, user);
    } catch (err) {
      return done(err);
    }
  }
));

passport.serializeUser((user, done) => {
  done(null, String(user._id));
});

passport.deserializeUser(async (id, done) => {
  try {
    if (typeof id !== 'string' || !mongoose.Types.ObjectId.isValid(id)) {
      return done(null, false);
    }
    await connectToDatabase();
    const user = await User.findById(id).lean();
    if (!user) return done(null, false);
    return done(null, user);
  } catch (err) {
    return done(err);
  }
});

app.use(passport.initialize());
app.use(passport.session());

// Verify Origin/Host (or explicit X-Requested-With header) on cookie-authenticated mutations
const verifySameOrigin = (req, res, next) => {
  if (!['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method)) return next();

  const origin = req.headers.origin;
  const forwardedHost = req.headers['x-forwarded-host'];
  const hostHeader = typeof forwardedHost === 'string'
    ? forwardedHost.split(',')[0].trim()
    : req.headers.host;

  if (origin) {
    try {
      const originHost = new URL(origin).host;
      if (hostHeader && originHost === hostHeader) {
        return next();
      }
      return res.status(403).json({ error: 'Cross-origin request blocked.' });
    } catch (e) {
      return res.status(403).json({ error: 'Invalid Origin header.' });
    }
  }

  if (req.headers['x-requested-with'] === 'XMLHttpRequest') {
    return next();
  }

  return res.status(403).json({ error: 'Request verification failed.' });
};

const requireAuth = (req, res, next) => {
  if (!req.isAuthenticated || !req.isAuthenticated() || !req.user) {
    return res.status(401).json({ error: 'Authentication required. Please log in.' });
  }
  next();
};

// -------------------------------------------------------------
// User Data Loader (Strictly Scoped to userId)
// -------------------------------------------------------------
async function loadUserBundle(userId) {
  const [userDoc, displayDocs, trackDocs, todoDocs] = await Promise.all([
    User.findById(userId).lean(),
    DisplayBadge.find({ userId }).sort({ order: 1, createdAt: 1 }).lean(),
    TrackedCard.find({ userId }).sort({ order: 1, createdAt: 1 }).lean(),
    TodoItem.find({ userId }).sort({ order: 1, createdAt: 1 }).lean()
  ]);

  const notes = userDoc && Array.isArray(userDoc.notes) && userDoc.notes.length > 0
    ? userDoc.notes.map((n) => ({
      id: String(n.id),
      title: n.title || 'Note',
      content: n.content || ''
    }))
    : [{ id: 'note-1', title: 'Note 1', content: '' }];

  const activeNoteId = userDoc && userDoc.activeNoteId && notes.some((n) => n.id === userDoc.activeNoteId)
    ? userDoc.activeNoteId
    : notes[0].id;

  return {
    profile: {
      place: userDoc?.profile?.place || '#---',
      rank: userDoc?.profile?.rank || 'Rank',
      points: userDoc?.profile?.points || '0 pts'
    },
    display: displayDocs.map((d) => ({
      id: d.clientId,
      threadId: d.threadId,
      commentLink: d.commentLink || '',
      title: d.title || '',
      imgSrc: d.imgSrc || '',
      category: d.category || 'Other',
      mediaType: d.mediaType || 'anime'
    })),
    track: trackDocs.map((c) => ({
      id: c.clientId,
      threadId: c.threadId,
      commentLink: c.commentLink || '',
      title: c.title || '',
      badgeImg: c.badgeImg || '',
      status: c.status || 'planned',
      isReviewing: Boolean(c.isReviewing),
      isCompletedTodo: Boolean(c.isCompletedTodo),
      hadTodos: Boolean(c.hadTodos),
      challengeType: c.challengeType || 'single',
      category: c.category || 'Other',
      mediaType: c.mediaType || 'anime',
      mode: c.mode || '',
      cutOffDate: c.cutOffDate || ''
    })),
    todoList: todoDocs.map((t) => ({
      id: t.clientId,
      cardId: t.cardId || '',
      threadId: t.threadId || '',
      animeTitle: t.animeTitle || '',
      coverImage: t.coverImage || '',
      anilistId: typeof t.anilistId === 'number' ? t.anilistId : null,
      mediaType: t.mediaType || 'anime'
    })),
    notes,
    activeNoteId
  };
}

function regenerateSession(req) {
  return new Promise((resolve, reject) => {
    if (!req.session || typeof req.session.regenerate !== 'function') {
      return resolve();
    }
    req.session.regenerate((err) => (err ? reject(err) : resolve()));
  });
}

function loginUser(req, user) {
  return new Promise((resolve, reject) => {
    req.login(user, (err) => (err ? reject(err) : resolve()));
  });
}

function logoutUser(req) {
  return new Promise((resolve, reject) => {
    req.logout((err) => (err ? reject(err) : resolve()));
  });
}

function destroySession(req) {
  return new Promise((resolve) => {
    if (!req.session || typeof req.session.destroy !== 'function') {
      return resolve();
    }
    req.session.destroy(() => resolve());
  });
}

// -------------------------------------------------------------
// Auth Routes (Passport-Local + MongoDB)
// -------------------------------------------------------------
app.post('/api/auth/register', verifySameOrigin, ensureDbConnected, async (req, res) => {
  try {
    const username = validateUsername(req.body?.username);
    const password = typeof req.body?.password === 'string' ? req.body.password : '';

    if (!username) {
      return res.status(400).json({
        error: 'Username must be 2–32 characters using letters, numbers, "_", ".", or "-".'
      });
    }
    if (password.length < 6 || password.length > 128) {
      return res.status(400).json({ error: 'Password must be at least 6 characters.' });
    }

    const usernameLower = username.toLowerCase();
    const existing = await User.findOne({ usernameLower }).lean();
    if (existing) {
      return res.status(409).json({ error: 'Username is already taken. Try logging in instead.' });
    }

    const passwordHash = await bcrypt.hash(password, 10);
    const user = await User.create({
      username,
      usernameLower,
      passwordHash,
      profile: { place: '#---', rank: 'Rank', points: '0 pts' },
      notes: [{ id: 'note-1', title: 'Note 1', content: '' }],
      activeNoteId: 'note-1'
    });

    await regenerateSession(req);
    applySessionCookieFlags(req);
    await loginUser(req, user);
    const data = await loadUserBundle(user._id);

    return res.status(201).json({
      authenticated: true,
      user: sanitizeUser(user),
      data
    });
  } catch (err) {
    if (err && err.code === 11000) {
      return res.status(409).json({ error: 'Username is already taken.' });
    }
    console.error('Register error:', err.message);
    return res.status(500).json({ error: 'Could not create account.' });
  }
});

app.post('/api/auth/login', verifySameOrigin, ensureDbConnected, (req, res, next) => {
  passport.authenticate('local', async (err, user, info) => {
    if (err) {
      console.error('Login error:', err.message);
      return res.status(500).json({ error: 'Login failed.' });
    }
    if (!user) {
      return res.status(401).json({ error: info?.message || 'Invalid username or password.' });
    }
    try {
      await regenerateSession(req);
      applySessionCookieFlags(req);
      await loginUser(req, user);
      const data = await loadUserBundle(user._id);
      return res.json({
        authenticated: true,
        user: sanitizeUser(user),
        data
      });
    } catch (loginErr) {
      console.error('Session login error:', loginErr.message);
      return res.status(500).json({ error: 'Could not start session.' });
    }
  })(req, res, next);
});

app.post('/api/auth/logout', verifySameOrigin, async (req, res) => {
  try {
    await logoutUser(req);
    await destroySession(req);
    res.clearCookie(SESSION_COOKIE_NAME, {
      httpOnly: true,
      sameSite: isHttpsRequest(req) ? 'none' : 'lax',
      secure: isHttpsRequest(req)
    });
    return res.json({ ok: true });
  } catch (err) {
    console.error('Logout error:', err.message);
    return res.status(500).json({ error: 'Logout failed.' });
  }
});

app.get('/api/auth/me', ensureDbConnected, async (req, res) => {
  if (!req.isAuthenticated || !req.isAuthenticated() || !req.user) {
    return res.status(401).json({ authenticated: false, user: null });
  }
  try {
    const data = await loadUserBundle(req.user._id);
    return res.json({
      authenticated: true,
      user: sanitizeUser(req.user),
      data
    });
  } catch (err) {
    console.error('/api/auth/me error:', err.message);
    return res.status(500).json({ error: err.message });
  }
});

// -------------------------------------------------------------
// User Data Auto-Sync Routes (Strictly Authenticated & Owned)
// -------------------------------------------------------------
app.get('/api/user/data', ensureDbConnected, requireAuth, async (req, res) => {
  try {
    const data = await loadUserBundle(req.user._id);
    return res.json(data);
  } catch (err) {
    console.error('GET /api/user/data error:', err.message);
    return res.status(500).json({ error: err.message });
  }
});

app.put('/api/user/data', verifySameOrigin, ensureDbConnected, requireAuth, async (req, res) => {
  const userId = req.user._id;
  const body = req.body;
  if (!body || typeof body !== 'object') {
    return res.status(400).json({ error: 'Invalid sync payload.' });
  }

  // Validate and sanitize payload before mutating any collection
  const userUpdate = {};
  if (body.profile && typeof body.profile === 'object') {
    userUpdate.profile = {
      place: sanitizeText(body.profile.place, 40) || '#---',
      rank: sanitizeText(body.profile.rank, 60) || 'Rank',
      points: sanitizeText(body.profile.points, 60) || '0 pts'
    };
  }

  if (Array.isArray(body.notes)) {
    const cleanNotes = body.notes.slice(0, 100).map((n, idx) => ({
      id: sanitizeText(n?.id, 100) || `note-${idx + 1}`,
      title: sanitizeText(n?.title, 120) || `Note ${idx + 1}`,
      content: typeof n?.content === 'string' ? n.content.slice(0, 50000) : ''
    }));
    userUpdate.notes = cleanNotes.length > 0 ? cleanNotes : [{ id: 'note-1', title: 'Note 1', content: '' }];
    const requestedActiveId = sanitizeText(body.activeNoteId, 100);
    userUpdate.activeNoteId = userUpdate.notes.some((n) => n.id === requestedActiveId)
      ? requestedActiveId
      : userUpdate.notes[0].id;
  } else if (typeof body.activeNoteId === 'string') {
    userUpdate.activeNoteId = sanitizeText(body.activeNoteId, 100);
  }

  let preparedDisplay = null;
  if (Array.isArray(body.display)) {
    const seen = new Set();
    preparedDisplay = [];
    body.display.slice(0, 2000).forEach((item, idx) => {
      if (!item || typeof item !== 'object') return;
      const clientId = sanitizeText(item.id, 120) || `display-${Date.now()}-${idx}`;
      if (seen.has(clientId)) return;
      seen.add(clientId);
      preparedDisplay.push({
        userId,
        clientId,
        threadId: sanitizeText(String(item.threadId ?? ''), 60) || '0',
        commentLink: sanitizeUrl(item.commentLink),
        title: sanitizeText(item.title, 250) || `Thread #${sanitizeText(String(item.threadId ?? ''), 60)}`,
        imgSrc: sanitizeUrl(item.imgSrc),
        category: sanitizeText(item.category, 80) || 'Other',
        mediaType: normalizeMediaType(item.mediaType),
        order: idx
      });
    });
  }

  let preparedTrack = null;
  if (Array.isArray(body.track)) {
    const seen = new Set();
    preparedTrack = [];
    body.track.slice(0, 2000).forEach((item, idx) => {
      if (!item || typeof item !== 'object') return;
      const clientId = sanitizeText(item.id, 120) || `card-${Date.now()}-${idx}`;
      if (seen.has(clientId)) return;
      seen.add(clientId);
      preparedTrack.push({
        userId,
        clientId,
        threadId: sanitizeText(String(item.threadId ?? ''), 60) || '0',
        commentLink: sanitizeUrl(item.commentLink),
        title: sanitizeText(item.title, 250) || `Thread #${sanitizeText(String(item.threadId ?? ''), 60)}`,
        badgeImg: sanitizeUrl(item.badgeImg),
        status: normalizeStatus(item.status),
        isReviewing: Boolean(item.isReviewing),
        isCompletedTodo: Boolean(item.isCompletedTodo),
        hadTodos: Boolean(item.hadTodos),
        challengeType: sanitizeText(item.challengeType, 60) || 'single',
        category: sanitizeText(item.category, 80) || 'Other',
        mediaType: normalizeMediaType(item.mediaType),
        mode: sanitizeText(item.mode, 40),
        cutOffDate: sanitizeText(item.cutOffDate, 20),
        order: idx
      });
    });
  }

  let preparedTodo = null;
  if (Array.isArray(body.todoList)) {
    const seen = new Set();
    preparedTodo = [];
    body.todoList.slice(0, 3000).forEach((item, idx) => {
      if (!item || typeof item !== 'object') return;
      const animeTitle = sanitizeText(item.animeTitle, 250);
      if (!animeTitle) return;
      const clientId = sanitizeText(item.id, 120) || `todo-${Date.now()}-${idx}`;
      if (seen.has(clientId)) return;
      seen.add(clientId);
      const parsedId = Number(item.anilistId);
      preparedTodo.push({
        userId,
        clientId,
        cardId: sanitizeText(item.cardId, 120),
        threadId: sanitizeText(String(item.threadId ?? ''), 60),
        animeTitle,
        coverImage: sanitizeUrl(item.coverImage),
        anilistId: Number.isInteger(parsedId) && parsedId > 0 ? parsedId : null,
        mediaType: normalizeMediaType(item.mediaType),
        order: idx
      });
    });
  }

  try {
    await runWithUserLock(userId, async () => {
      const ops = [];
      if (Object.keys(userUpdate).length > 0) {
        ops.push(User.updateOne({ _id: userId }, { $set: userUpdate }));
      }
      if (preparedDisplay !== null) {
        ops.push(
          DisplayBadge.deleteMany({ userId }).then(() =>
            preparedDisplay.length > 0 ? DisplayBadge.insertMany(preparedDisplay) : null
          )
        );
      }
      if (preparedTrack !== null) {
        ops.push(
          TrackedCard.deleteMany({ userId }).then(() =>
            preparedTrack.length > 0 ? TrackedCard.insertMany(preparedTrack) : null
          )
        );
      }
      if (preparedTodo !== null) {
        ops.push(
          TodoItem.deleteMany({ userId }).then(() =>
            preparedTodo.length > 0 ? TodoItem.insertMany(preparedTodo) : null
          )
        );
      }
      await Promise.all(ops);
    });

    return res.json({ ok: true, syncedAt: new Date().toISOString() });
  } catch (err) {
    console.error('PUT /api/user/data error:', err.message);
    return res.status(500).json({ error: 'Failed to sync data to MongoDB.' });
  }
});

app.patch('/api/display-badges/:clientId', verifySameOrigin, ensureDbConnected, requireAuth, async (req, res) => {
  try {
    const clientId = sanitizeText(req.params.clientId, 120);
    if (!clientId) {
      return res.status(400).json({ error: 'Invalid badge ID.' });
    }

    const update = {};
    if (typeof req.body?.title === 'string') {
      const cleanTitle = sanitizeText(req.body.title, 250);
      if (!cleanTitle) {
        return res.status(400).json({ error: 'Badge title cannot be empty.' });
      }
      update.title = cleanTitle;
    }
    if (typeof req.body?.imgSrc === 'string') {
      update.imgSrc = sanitizeUrl(req.body.imgSrc);
    }

    if (Object.keys(update).length === 0) {
      return res.status(400).json({ error: 'No valid fields to update.' });
    }

    const updated = await DisplayBadge.findOneAndUpdate(
      { userId: req.user._id, clientId },
      { $set: update },
      { returnDocument: 'after' }
    ).lean();

    if (!updated) {
      return res.status(404).json({ error: 'Display badge not found.' });
    }

    return res.json({
      id: updated.clientId,
      threadId: updated.threadId,
      commentLink: updated.commentLink || '',
      title: updated.title || '',
      imgSrc: updated.imgSrc || '',
      category: updated.category || 'Other',
      mediaType: updated.mediaType || 'anime'
    });
  } catch (err) {
    console.error('PATCH /api/display-badges error:', err.message);
    return res.status(500).json({ error: 'Failed to update display badge.' });
  }
});

// -------------------------------------------------------------
// Catalog Database Routes (No Offline Fallback)
// -------------------------------------------------------------
app.get('/api/init-data', ensureDbConnected, async (req, res) => {
  try {
    const [challenges, badges] = await Promise.all([
      Challenge.find({}).lean(),
      Badge.find({}).lean()
    ]);
    return res.json({ challenges, badges, source: 'mongodb' });
  } catch (err) {
    console.error('MongoDB /api/init-data query failed:', err.message);
    return res.status(500).json({ error: err.message });
  }
});

app.get('/api/challenges', ensureDbConnected, async (req, res) => {
  try {
    const challenges = await Challenge.find({}).lean();
    return res.json(challenges);
  } catch (e) {
    console.error('MongoDB /api/challenges query failed:', e.message);
    return res.status(500).json({ error: e.message });
  }
});

app.get('/api/badges', ensureDbConnected, async (req, res) => {
  try {
    const badges = await Badge.find({}).lean();
    return res.json(badges);
  } catch (e) {
    console.error('MongoDB /api/badges query failed:', e.message);
    return res.status(500).json({ error: e.message });
  }
});

// Diagnostic health check
app.get('/api/health', async (req, res) => {
  try {
    await connectToDatabase();
    res.json({
      status: 'healthy',
      mongoReadyState: mongoose.connection.readyState,
      dbName: mongoose.connection.name || null,
      challengesCount: await Challenge.countDocuments(),
      badgesCount: await Badge.countDocuments(),
      usersCount: await User.countDocuments()
    });
  } catch (err) {
    res.status(500).json({
      status: 'unhealthy',
      mongoReadyState: mongoose.connection.readyState,
      error: err.message
    });
  }
});

// -------------------------------------------------------------
// External Proxy Routes (No DB required)
// -------------------------------------------------------------
app.get('/api/awc-profile/:username', async (req, res) => {
  const { username } = req.params;
  if (!isSafeAwcUsername(username)) {
    return res.status(400).json({ error: 'Invalid username format.' });
  }
  try {
    const cardUrl = `https://awc.moe/challenger/${encodeURIComponent(username)}/card`;
    const resp = await fetch(cardUrl, {
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36'
      }
    });
    if (!resp.ok) {
      return res.status(resp.status).json({ error: `AWC returned status ${resp.status}` });
    }
    const svgText = await resp.text();
    const placeMatch = svgText.match(/class=["'][^"']*placement[^"']*["'][^>]*>\s*(#\d+)\s*<\/text>/i)
      || svgText.match(/>\s*(#\d{1,5})\s*<\/text>/i);
    const labelMatch = svgText.match(/class=["'][^"']*label[^"']*["'][^>]*>\s*(\d+)\s*p\s*-\s*([A-Za-z0-9\s]+?)\s*<\/text>/i);

    const place = placeMatch ? placeMatch[1] : null;
    const points = labelMatch ? `${labelMatch[1]} points` : null;
    const rank = labelMatch ? labelMatch[2].trim() : null;

    return res.json({ place, points, rank });
  } catch (err) {
    console.warn(`Error fetching AWC profile for ${username}:`, err.message);
    return res.status(500).json({ error: err.message });
  }
});

app.get('/api/awc-challenger/:username', async (req, res) => {
  const { username } = req.params;
  if (!isSafeAwcUsername(username)) {
    return res.status(400).json({ error: 'Invalid username format.' });
  }
  try {
    const pageUrl = `https://awc.moe/challenger/${encodeURIComponent(username)}`;
    const resp = await fetch(pageUrl, {
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36'
      }
    });
    if (!resp.ok) {
      return res.status(resp.status).json({ error: `AWC returned status ${resp.status}` });
    }
    const htmlText = await resp.text();
    return res.type('text/html').send(htmlText);
  } catch (err) {
    console.warn(`Error fetching AWC challenger page for ${username}:`, err.message);
    return res.status(500).json({ error: err.message });
  }
});

// -------------------------------------------------------------
// Main SSR Route: Queries MongoDB for req.user._id and renders in Pug
// -------------------------------------------------------------
app.get('/', async (req, res) => {
  const initialState = {
    authenticated: false,
    user: null,
    data: null,
    dbError: null
  };

  try {
    await connectToDatabase();
    if (req.isAuthenticated && req.isAuthenticated() && req.user) {
      initialState.authenticated = true;
      initialState.user = sanitizeUser(req.user);
      initialState.data = await loadUserBundle(req.user._id);
    }
  } catch (err) {
    console.error('✗ SSR MongoDB Error:', err.message);
    initialState.dbError = `MongoDB connection error: ${err.message}`;
  }

  res.render('index', {
    serializedInitialState: safeJsonForScript(initialState)
  });
});

// Error handler (No offline mock fallback)
app.use((err, req, res, next) => {
  if (err && (err.name === 'MongooseError' || err.name === 'MongoNetworkError' || (err.message && err.message.includes('buffering timed out')))) {
    console.error('[Database] MongoDB error:', err.message);
    return res.status(503).json({ error: `MongoDB unavailable: ${err.message}` });
  }
  next(err);
});

if (require.main === module) {
  app.listen(PORT, '0.0.0.0', () => {
    console.log(`Server running on http://localhost:${PORT}`);
  });
}

module.exports = app;