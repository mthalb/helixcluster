const express = require('express');
const http = require('http');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { Server } = require('socket.io');

// optional local env files, so `npm start` works without a host dashboard
for (const file of ['.env', '.env.local', '.env.development.local']) {
  const full = path.join(__dirname, file);
  if (typeof process.loadEnvFile !== 'function' || !fs.existsSync(full)) continue;
  try { process.loadEnvFile(full); } catch (err) { console.warn('Could not read ' + file + ':', err.message); }
}

const app = express();
const server = http.createServer(app);
const io = new Server(server, { maxHttpBufferSize: 4000 });

app.disable('x-powered-by');
app.use(express.json({ limit: '2kb' }));
app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
  res.setHeader('Content-Security-Policy', [
    "default-src 'self'",
    // the pages use small inline scripts and inline style attributes
    "script-src 'self' 'unsafe-inline'",
    "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
    'font-src https://fonts.gstatic.com',
    "img-src 'self' data:",
    "connect-src 'self'",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
  ].join('; '));
  next();
});
app.use(express.static(path.join(__dirname, 'public')));

// ---------- saved state ----------
let db = null;
let data = { bans: [], reports: [], flagged: [], feedback: [], seenIp: [], dms: {}, users: Object.create(null) };

// expired bans stay around for a week so appeals can still be answered
const BAN_HISTORY_MS = 7 * 864e5;
function pruneState() {
  const cutoff = Date.now() - BAN_HISTORY_MS;
  data.bans = (data.bans || []).filter(b => b.until > cutoff);
  data.reports = (data.reports || []).slice(0, 200);
  data.flagged = (data.flagged || []).slice(0, 200);
  data.feedback = (data.feedback || []).slice(0, 200);
  if (data.seenIp && data.seenIp.length > 20000) data.seenIp = data.seenIp.slice(-20000);
  if (!data.users || typeof data.users !== 'object') data.users = Object.create(null);
  if (data.dms && typeof data.dms === 'object') {
    for (const [key, box] of Object.entries(data.dms)) {
      if (!box || !Array.isArray(box.messages)) { delete data.dms[key]; continue; }
      box.messages = box.messages.slice(-50);
      if (!box.unread || typeof box.unread !== 'object') box.unread = {};
    }
    const keys = Object.keys(data.dms);
    for (const key of keys.slice(0, Math.max(0, keys.length - 500))) delete data.dms[key];
  }
}

async function load() {
  if (!process.env.MONGODB_URI) {
    console.log('No MONGODB_URI: bans and accounts reset on restart');
    return pruneState();
  }
  const { MongoClient } = require('mongodb');
  const client = await new MongoClient(process.env.MONGODB_URI).connect();
  db = client.db('chirkut').collection('state');
  const saved = await db.findOne({ _id: 'main' });
  data = { ...data, ...(saved || {}) };
  // a prototype-less map keeps old or odd usernames from touching Object.prototype
  data.users = Object.assign(Object.create(null), data.users && typeof data.users === 'object' ? data.users : {});
  pruneState();
}

function save() {
  if (!db) return Promise.resolve();
  return db.replaceOne({ _id: 'main' }, { ...data, _id: 'main' }, { upsert: true }).catch(console.error);
}

setInterval(() => { pruneState(); save(); }, 60e3).unref();

// ---------- helpers ----------
// PROXY_HOPS = number of proxies your host puts in front of the server
const HOPS = process.env.PROXY_HOPS === undefined ? 1 : Math.max(0, Number(process.env.PROXY_HOPS) || 0);
const ipOf = (headers, fallback) => {
  if (process.env.DEBUG_IP) console.log('x-forwarded-for:', headers['x-forwarded-for']);
  const list = String(headers['x-forwarded-for'] || '').split(',').map(x => x.trim()).filter(Boolean);
  return (HOPS && list[list.length - HOPS]) || fallback || '';
};

// account bans block the IP for 24 hours at most, so people sharing it are not stuck
const isBanned = (ip, cid, user) => data.bans.some(b => b.until > Date.now() &&
  (b.cid === cid || (user && b.user === user) || (b.ip === ip && (!b.user || Date.now() < b.ipUntil))));

const BAD = ['fuck', 'bitch', 'porn', 'sex', 'chudi', 'magi', 'khanki', 'bokachoda']; // edit this list
const words = () => data.words || BAD;
let censorRule = { key: null, re: null };
function censor(text) {
  const list = words();
  const key = list.join('\u0000');
  if (censorRule.key !== key) {
    const pattern = list.filter(Boolean).map(w => String(w).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|');
    censorRule = {
      key,
      re: pattern ? new RegExp(`(?<![\\p{L}\\p{M}\\p{N}_])(${pattern})(?![\\p{L}\\p{M}\\p{N}_])`, 'giu') : null,
    };
  }
  const t = String(text).normalize('NFC');
  return censorRule.re ? t.replace(censorRule.re, '****') : t;
}

function stat(key) {
  const st = data.stats = data.stats || { days: {}, hours: Array(24).fill(0), one: 0, group: 0 };
  if (!Array.isArray(st.hours)) st.hours = Array(24).fill(0);
  if (key !== 'visit') return st[key]++;
  const local = new Date(Date.now() + 6 * 3600e3), day = local.toISOString().slice(0, 10); // Bangladesh time
  st.days[day] = (st.days[day] || 0) + 1;
  st.hours[local.getUTCHours()]++;
  for (const old of Object.keys(st.days).sort().slice(0, -14)) delete st.days[old];
}

const blockedText = t =>
  /(https?:|www\.|\.(com|net|org|online|xyz|bd|me|io)\b)/i.test(t) ||
  /\d([\s\-.]*\d){6,}/.test(t.replace(/[০-৯]/g, d => d.charCodeAt(0) - 2534));

// ---------- private chats between friends ----------
const dmKey = (a, b) => [a, b].sort().join('|');
const userOf = name => (data.users && Object.prototype.hasOwnProperty.call(data.users, name) ? data.users[name] : null);
const areFriends = (a, b) => {
  const u = userOf(a);
  return !!u && Array.isArray(u.friends) && u.friends.includes(b);
};
const dmBox = key => {
  data.dms = data.dms || {};
  return data.dms[key] || (data.dms[key] = { messages: [], unread: {} });
};
const socketsOf = name => [...io.of('/').sockets.values()].filter(s => s.data.user === name);

// ---------- live chat ----------
const waiting = new Set();
const blocks = new Set();
const votes = new Map();
const rooms = new Map();
const online = () => io.emit('online', io.of('/').sockets.size);
const pairKey = (a, b) => [a.data.cid, b.data.cid].sort().join('|');

function leave(s) {
  waiting.delete(s);
  const p = s.data.partner;
  if (p) { s.data.partner = p.data.partner = null; p.emit('left'); }
  const dm = s.data.dm;
  if (dm) {
    s.data.dm = null;
    s.leave(dm.room);
    s.to(dm.room).emit('dm-left', s.data.user);
  }
  const r = s.data.room;
  if (!r) return;
  const nick = s.data.nick;
  s.leave(r);
  s.data.room = s.data.nick = null;
  const n = (rooms.get(r) || 1) - 1;
  if (n > 0) {
    rooms.set(r, n);
    io.to(r).emit('sys', nick + ' left');
    io.to(r).emit('count', n);
  } else rooms.delete(r);
}

function match(s) {
  for (const o of waiting) {
    if (blocks.has(pairKey(s, o))) continue;
    waiting.delete(o);
    s.data.recent = []; o.data.recent = [];
    stat('one');
    s.data.partner = s.data.last = o;
    o.data.partner = o.data.last = s;
    s.emit('matched'); o.emit('matched');
    return;
  }
  waiting.add(s);
  s.emit('waiting');
}

function kick() {
  for (const s of io.of('/').sockets.values())
    if (isBanned(s.data.ip, s.data.cid, s.data.user)) { s.emit('banned'); leave(s); s.disconnect(true); }
}

function report(by, target, reason) {
  if (!target || target === by) return false;
  data.reports.unshift({
    id: crypto.randomUUID(), at: Date.now(), reason: String(reason || '').slice(0, 200),
    ip: target.data.ip, cid: target.data.cid, user: target.data.user, messages: [...target.data.recent],
  });
  data.reports = data.reports.slice(0, 200);
  const set = votes.get(target.data.ip) || new Set();
  votes.set(target.data.ip, set.add(by.data.ip));
  if (set.size >= 3) { // 3 different people: warning, then 1 hour, then 1 day
    data.strikes = data.strikes || {};
    const key = target.data.user || target.data.cid, n = data.strikes[key] = (data.strikes[key] || 0) + 1;
    votes.delete(target.data.ip);
    if (n === 1) target.emit('warn');
    else {
      data.bans.push({
        id: crypto.randomUUID(), ip: target.data.ip, cid: target.data.cid, user: target.data.user,
        ipUntil: Date.now() + 86400e3, until: Date.now() + (n === 2 ? 3600e3 : 86400e3),
      });
      kick();
    }
  }
  save();
  return true;
}

const verify = require('./accounts')({ app, io, get: () => data, save, ipOf, isBanned, censor });

io.use((s, next) => {
  const auth = s.handshake.auth || {};
  const ip = ipOf(s.handshake.headers, s.handshake.address);
  const cid = String(auth.cid || '').slice(0, 64);
  if (cid.length < 8) return next(new Error('no'));
  const user = verify(auth.token);
  if (isBanned(ip, cid, user)) return next(new Error('banned'));
  if ([...io.of('/').sockets.values()].filter(x => x.data.ip === ip).length >= 8) return next(new Error('busy'));
  Object.assign(s.data, { ip, cid, user, recent: [], times: [], reports: [] });
  next();
});

io.on('connection', s => {
  const who = crypto.createHash('sha256').update(s.data.ip).digest('base64').slice(0, 12);
  data.seenIp = data.seenIp || [];
  if (!data.seenIp.includes(who)) { data.seenIp.push(who); save(); }
  stat('visit');
  online();

  s.on('find', () => { leave(s); match(s); });

  s.on('group', () => {
    leave(s);
    s.data.recent = [];
    stat('group');
    const r = [...rooms].find(([, n]) => n < 20)?.[0] || crypto.randomUUID();
    rooms.set(r, (rooms.get(r) || 0) + 1);
    s.data.room = r;
    s.data.nick = 'Guest ' + crypto.randomInt(1000, 10000);
    s.join(r);
    s.emit('joined', s.data.nick);
    s.to(r).emit('sys', s.data.nick + ' joined');
    io.to(r).emit('count', rooms.get(r));
  });

  s.on('leave', () => leave(s));

  s.on('typing', () => {
    if (s.data.partner) s.data.partner.emit('typing');
    else if (s.data.room) s.to(s.data.room).emit('typing', s.data.nick);
  });

  s.on('msg', (text, quote, ack) => {
    if (typeof ack !== 'function') return;
    const now = Date.now(), t = String(text ?? '').trim(), q = String(quote ?? '').slice(0, 80);
    s.data.times = s.data.times.filter(x => now - x < 10000);
    if (!t || t.length > 400) return ack(false, 'empty');
    if (s.data.times.length >= (s.data.room ? 5 : 10)) return ack(false, 'slow');
    if (blockedText(t) || blockedText(q)) return ack(false, 'link');
    if (!s.data.partner && !s.data.room) return ack(false, 'ended');
    s.data.times.push(now);
    if (censor(t) !== t.normalize('NFC')) {
      data.flagged = [{ id: crypto.randomUUID(), at: now, ip: s.data.ip, cid: s.data.cid, user: s.data.user, text: t },
        ...(data.flagged || [])].slice(0, 200);
      save();
    }
    s.data.recent = [...s.data.recent, q ? `(reply to “${q}”) ${t}` : t].slice(-10);
    const payload = { text: censor(t), quote: censor(q) };
    if (s.data.partner) s.data.partner.emit('msg', payload);
    else s.to(s.data.room).emit('msg', { ...payload, nick: s.data.nick, from: s.id });
    ack(true, payload.text);
  });

  s.on('report', (reason, id, ack) => {
    const now = Date.now();
    s.data.reports = (s.data.reports || []).filter(t => now - t < 60e3);
    let ok = false;
    if (s.data.reports.length < 5) {
      if (s.data.room) {
        const t = io.of('/').sockets.get(id);
        if (t && t.data.room === s.data.room) ok = report(s, t, reason);
      } else if (s.data.last) {
        ok = report(s, s.data.last, reason);
        s.data.last = null;
      }
    }
    if (ok) s.data.reports.push(now);
    if (typeof ack === 'function') ack(ok);
  });

  s.on('block', () => {
    const p = s.data.partner;
    if (p) { blocks.add(pairKey(s, p)); leave(s); }
  });

  s.on('dm', (name, ack) => {
    if (typeof ack !== 'function') return;
    const to = String(name || '').trim().toLowerCase();
    if (!s.data.user || to === s.data.user || !/^[a-z0-9_]{3,16}$/.test(to) || !areFriends(s.data.user, to))
      return ack({ error: 'You can only privately chat with friends.' });
    leave(s);
    const key = dmKey(s.data.user, to), room = 'dm:' + key, box = dmBox(key);
    box.unread[s.data.user] = 0;
    s.join(room);
    s.data.dm = { with: to, room };
    s.to(room).emit('dm-online', s.data.user);
    save();
    ack({
      ok: true, me: s.data.user, with: to, online: socketsOf(to).length > 0,
      history: box.messages.map(m => ({ ...m })),
    });
  });

  s.on('dm-msg', (text, quote, ack) => {
    if (typeof ack !== 'function') return;
    const dm = s.data.dm;
    const now = Date.now(), t = String(text ?? '').trim(), q = String(quote ?? '').slice(0, 80);
    s.data.times = s.data.times.filter(x => now - x < 10000);
    if (!t || t.length > 400) return ack(false, 'empty');
    if (s.data.times.length >= 10) return ack(false, 'slow');
    if (blockedText(t) || blockedText(q)) return ack(false, 'link');
    if (!dm) return ack(false, 'ended');
    s.data.times.push(now);
    const clean = { from: s.data.user, text: censor(t), quote: censor(q), at: now };
    if (censor(t) !== t.normalize('NFC')) {
      data.flagged = [{ id: crypto.randomUUID(), at: now, ip: s.data.ip, cid: s.data.cid, user: s.data.user, text: t },
        ...(data.flagged || [])].slice(0, 200);
    }
    s.data.recent = [...s.data.recent, q ? `(reply to “${q}”) ${t}` : t].slice(-10);
    const box = dmBox(dmKey(s.data.user, dm.with));
    box.messages = [...box.messages, clean].slice(-50);
    const friendIsHere = socketsOf(dm.with).some(x => x.data.dm && x.data.dm.room === dm.room);
    if (!friendIsHere) box.unread[dm.with] = Math.min(99, (box.unread[dm.with] || 0) + 1);
    s.to(dm.room).emit('dm-msg', clean);
    for (const x of socketsOf(dm.with))
      if (!(x.data.dm && x.data.dm.room === dm.room)) x.emit('dm-ping', { from: s.data.user, text: clean.text.slice(0, 80) });
    save();
    ack(true, clean);
  });

  s.on('dm-typing', () => { if (s.data.dm) s.to(s.data.dm.room).emit('dm-typing', s.data.user); });

  s.on('disconnect', () => { leave(s); online(); });
});

// ---------- http api ----------
app.get('/healthz', (req, res) => res.json({ ok: true, db: Boolean(db), online: io.of('/').sockets.size }));

// banned people cannot open a socket, so unban requests come over HTTP
app.post('/api/appeal', (req, res) => {
  const ip = ipOf(req.headers, req.socket.remoteAddress), cid = String(req.body.cid || '').slice(0, 64);
  const text = String(req.body.text || '').trim().slice(0, 300);
  const ban = data.bans.find(b => b.until > Date.now() && (b.ip === ip || b.cid === cid));
  if (!ban || !text) return res.sendStatus(400);
  if (ban.appeal) return res.sendStatus(409);
  ban.appeal = text;
  save();
  res.json({});
});

const lastFeedback = new Map();
app.post('/api/feedback', (req, res) => {
  const ip = ipOf(req.headers, req.socket.remoteAddress), text = String(req.body.text || '').trim().slice(0, 300);
  if (!text) return res.sendStatus(400);
  if (Date.now() - (lastFeedback.get(ip) || 0) < 60e3) return res.sendStatus(429);
  lastFeedback.set(ip, Date.now());
  data.feedback = [{ id: crypto.randomUUID(), at: Date.now(), text }, ...(data.feedback || [])].slice(0, 200);
  save();
  res.json({});
});
app.post('/api/delete-feedback', admin, (req, res) => {
  data.feedback = (data.feedback || []).filter(f => f.id !== req.body.id);
  save();
  res.json({});
});

const fails = new Map();
function admin(req, res, next) {
  const hash = v => crypto.createHash('sha256').update(String(v)).digest();
  const pass = process.env.ADMIN_PASSWORD, ip = ipOf(req.headers, req.socket.remoteAddress), n = fails.get(ip) || 0;
  if (n >= 10 || !pass || !crypto.timingSafeEqual(hash(req.get('x-pass')), hash(pass))) {
    fails.set(ip, n + 1);
    return res.sendStatus(401);
  }
  next();
}

app.get('/api/admin', admin, (req, res) => {
  const now = Date.now();
  res.json({
    stats: data.stats, flagged: data.flagged || [], words: words(),
    online: io.of('/').sockets.size, db: Boolean(db), uptime: process.uptime(),
    feedback: data.feedback || [], visitors: (data.seenIp || []).length,
    reports: data.reports || [],
    bans: (data.bans || []).filter(b => b.until > now),
    // all appeals, including ones whose ban has already run out
    appeals: (data.bans || []).filter(b => b.appeal),
  });
});

app.post('/api/ban', admin, (req, res) => {
  const r = [...(data.reports || []), ...(data.flagged || [])].find(x => x.id === req.body.id);
  const hours = Math.min(Number(req.body.hours), 876000);
  if (!r || !(hours > 0)) return res.sendStatus(400);
  data.bans.push({
    id: crypto.randomUUID(), ip: r.ip, cid: r.cid, user: r.user,
    ipUntil: Date.now() + 86400e3, until: Date.now() + hours * 3600e3,
  });
  save();
  kick();
  res.json({});
});

app.post('/api/delete-report', admin, (req, res) => {
  data.reports = (data.reports || []).filter(r => r.id !== req.body.id);
  save();
  res.json({});
});
app.post('/api/delete-flagged', admin, (req, res) => {
  data.flagged = (data.flagged || []).filter(f => f.id !== req.body.id);
  save();
  res.json({});
});
app.post('/api/words', admin, (req, res) => {
  if (!Array.isArray(req.body.words)) return res.sendStatus(400);
  data.words = req.body.words.map(w => String(w).normalize('NFC').trim()).filter(Boolean).slice(0, 200);
  save();
  res.json({});
});
app.post('/api/unban', admin, (req, res) => {
  data.bans = (data.bans || []).filter(b => b.id !== req.body.id);
  save();
  res.json({});
});

const cleanup = setInterval(() => {
  for (const [ip, t] of lastFeedback) if (Date.now() - t > 600e3) lastFeedback.delete(ip);
  fails.clear();
}, 600e3);
cleanup.unref();

if (!process.env.ADMIN_PASSWORD) console.warn('ADMIN_PASSWORD is not set: /admin.html stays locked until it is');

const port = Number(process.env.PORT) || 3000;
load()
  .catch(err => console.error('Could not load saved data:', err))
  .finally(() => server.listen(port, () => console.log('Chirkut running on http://localhost:' + port)));

let closing = false;
async function shutdown(signal) {
  if (closing) return;
  closing = true;
  console.log(signal + ' received, saving state...');
  pruneState();
  await save();
  io.close();
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 3000).unref();
}
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));
