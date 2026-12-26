const express = require('express'), http = require('http'), crypto = require('crypto'), path = require('path');
const { Server } = require('socket.io');
const app = express(), server = http.createServer(app), io = new Server(server, { maxHttpBufferSize: 4000 });
app.use(express.json({ limit: '2kb' }));
app.use(express.static(path.join(__dirname, 'public')));

let db = null, data = { bans: [], reports: [] };
async function load() {
  if (!process.env.MONGODB_URI) return console.log('No MONGODB_URI: bans reset on restart');
  const { MongoClient } = require('mongodb');
  const client = await new MongoClient(process.env.MONGODB_URI).connect();
  db = client.db('chirkut').collection('state');
  data = (await db.findOne({ _id: 'main' })) || data;
}
const save = () => db && db.replaceOne({ _id: 'main' }, { _id: 'main', bans: data.bans, reports: data.reports, seenIp: data.seenIp || [], feedback: data.feedback || [] }, { upsert: true }).catch(console.error);

const ipOf = (h, fallback) => (h['x-forwarded-for'] || fallback || '').split(',')[0].trim();
const isBanned = (ip, cid) => data.bans.some(b => b.until > Date.now() && (b.ip === ip || b.cid === cid));
const BAD = ['fuck', 'bitch', 'porn', 'sex', 'chudi', 'magi', 'khanki', 'bokachoda']; // edit this list
const badRe = new RegExp(`(?<![\\p{L}\\p{M}\\p{N}_])(${BAD.join('|')})(?![\\p{L}\\p{M}\\p{N}_])`, 'giu');
const censor = t => t.normalize('NFC').replace(badRe, '****');
const blockedText = t =>
  /(https?:|www\.|\.(com|net|org|online|xyz|bd|me|io)\b)/i.test(t) ||
  /\d([\s\-.]*\d){6,}/.test(t.replace(/[০-৯]/g, d => d.charCodeAt(0) - 2534));

const waiting = new Set(), blocks = new Set(), votes = new Map(), rooms = new Map();
const online = () => io.emit('online', io.of('/').sockets.size);
const pairKey = (a, b) => [a.data.cid, b.data.cid].sort().join('|');

function leave(s) {
  waiting.delete(s);
  const p = s.data.partner;
  if (p) { s.data.partner = p.data.partner = null; p.emit('left'); }
  const r = s.data.room;
  if (r) {
    s.leave(r); s.data.room = null;
    const n = rooms.get(r) - 1;
    if (n) { rooms.set(r, n); io.to(r).emit('count', n); } else rooms.delete(r);
  }
}
function match(s) {
  for (const o of waiting) {
    if (blocks.has(pairKey(s, o))) continue;
    waiting.delete(o);
    s.data.partner = s.data.last = o; o.data.partner = o.data.last = s;
    s.emit('matched'); o.emit('matched'); return;
  }
  waiting.add(s); s.emit('waiting');
}
function kick() {
  for (const s of io.of('/').sockets.values())
    if (isBanned(s.data.ip, s.data.cid)) { s.emit('banned'); leave(s); s.disconnect(true); }
}
function report(by, target, reason) {
  if (!target || target === by) return;
  data.reports.unshift({ id: crypto.randomUUID(), at: Date.now(), reason: String(reason).slice(0, 200),
    ip: target.data.ip, cid: target.data.cid, messages: [...target.data.recent] });
  data.reports = data.reports.slice(0, 200);
  const set = votes.get(target.data.ip) || new Set();
  votes.set(target.data.ip, set.add(by.data.ip));
  if (set.size >= 3) { // 3 different people: 1 hour ban
    data.bans.push({ id: crypto.randomUUID(), ip: target.data.ip, cid: target.data.cid, until: Date.now() + 3600e3 });
    votes.delete(target.data.ip); kick();
  }
  save();
}

io.use((s, next) => {
  const ip = ipOf(s.handshake.headers, s.handshake.address), cid = String(s.handshake.auth.cid || '').slice(0, 64);
  if (cid.length < 8) return next(new Error('no'));
  if (isBanned(ip, cid)) return next(new Error('banned'));
  if ([...io.of('/').sockets.values()].filter(x => x.data.ip === ip).length >= 8) return next(new Error('busy'));
  Object.assign(s.data, { ip, cid, recent: [], times: [] });
  next();
});

io.on('connection', s => {
  const who = crypto.createHash('sha256').update(s.data.ip).digest('base64').slice(0, 12);
  data.seenIp = data.seenIp || [];
  if (!data.seenIp.includes(who)) { data.seenIp.push(who); save(); }
  online();
  s.on('find', () => { leave(s); match(s); });
  s.on('group', () => {
    leave(s);
    let r = [...rooms].find(([, n]) => n < 20)?.[0] || crypto.randomUUID();
    rooms.set(r, (rooms.get(r) || 0) + 1);
    s.data.room = r; s.data.nick = 'Guest ' + crypto.randomInt(1000, 9999); s.join(r);
    s.emit('joined', s.data.nick); io.to(r).emit('count', rooms.get(r));
  });
  s.on('leave', () => leave(s));
  s.on('typing', () => s.data.partner?.emit('typing'));
  s.on('msg', (text, quote, ack) => {
    if (typeof ack !== 'function') return;
    const now = Date.now(), t = String(text).trim(), q = String(quote || '').slice(0, 80);
    s.data.times = s.data.times.filter(x => now - x < 10000);
    if (!t || t.length > 400 || s.data.times.length >= (s.data.room ? 5 : 10) || blockedText(t) || blockedText(q)) return ack(false);
    if (!s.data.partner && !s.data.room) return ack(false);
    s.data.times.push(now);
    s.data.recent = [...s.data.recent, q ? `(reply to “${q}”) ${t}` : t].slice(-10);
    if (s.data.partner) s.data.partner.emit('msg', { text: censor(t), quote: censor(q) });
    else s.to(s.data.room).emit('msg', { text: censor(t), quote: censor(q), nick: s.data.nick, from: s.id });
    ack(true, censor(t));
  });
  s.on('report', (reason, id) => {
    if (s.data.room) {
      const t = io.of('/').sockets.get(id);
      if (t?.data.room === s.data.room) report(s, t, reason);
    } else if (s.data.last) { report(s, s.data.last, reason); s.data.last = null; }
  });
  s.on('block', () => { const p = s.data.partner; if (p) { blocks.add(pairKey(s, p)); leave(s); } });
  s.on('disconnect', () => { leave(s); online(); });
});

// banned people cannot open a socket, so unban requests come over HTTP
app.post('/api/appeal', (req, res) => {
  const ip = ipOf(req.headers, req.socket.remoteAddress), cid = String(req.body.cid || '').slice(0, 64);
  const text = String(req.body.text || '').trim().slice(0, 300);
  const ban = data.bans.find(b => b.until > Date.now() && (b.ip === ip || b.cid === cid));
  if (!ban || !text) return res.sendStatus(400);
  if (ban.appeal) return res.sendStatus(409);
  ban.appeal = text;
  save(); res.json({});
});

const lastFeedback = new Map();
app.post('/api/feedback', (req, res) => {
  const ip = ipOf(req.headers, req.socket.remoteAddress), text = String(req.body.text || '').trim().slice(0, 300);
  if (!text) return res.sendStatus(400);
  if (Date.now() - (lastFeedback.get(ip) || 0) < 60e3) return res.sendStatus(429);
  lastFeedback.set(ip, Date.now());
  data.feedback = [{ id: crypto.randomUUID(), at: Date.now(), text }, ...(data.feedback || [])].slice(0, 200);
  save(); res.json({});
});
app.post('/api/delete-feedback', admin, (req, res) => { data.feedback = (data.feedback || []).filter(f => f.id !== req.body.id); save(); res.json({}); });

let fails = 0;
setInterval(() => (fails = 0), 600e3);
function admin(req, res, next) {
  const hash = v => crypto.createHash('sha256').update(String(v)).digest();
  const pass = process.env.ADMIN_PASSWORD;
  if (fails >= 10 || !pass || !crypto.timingSafeEqual(hash(req.get('x-pass')), hash(pass))) { fails++; return res.sendStatus(401); }
  next();
}
app.get('/api/admin', admin, (req, res) => res.json({ feedback: data.feedback || [], visitors: (data.seenIp || []).length, reports: data.reports, bans: data.bans.filter(b => b.until > Date.now()) }));
app.post('/api/ban', admin, (req, res) => {
  const r = data.reports.find(x => x.id === req.body.id), hours = Number(req.body.hours);
  if (!r || !(hours > 0)) return res.sendStatus(400);
  data.bans.push({ id: crypto.randomUUID(), ip: r.ip, cid: r.cid, until: Date.now() + hours * 3600e3 });
  save(); kick(); res.json({});
});
app.post('/api/delete-report', admin, (req, res) => { data.reports = data.reports.filter(r => r.id !== req.body.id); save(); res.json({}); });
app.post('/api/unban', admin, (req, res) => { data.bans = data.bans.filter(b => b.id !== req.body.id); save(); res.json({}); });

load().catch(console.error).finally(() => server.listen(process.env.PORT || 3000, () => console.log('Running')));
