const crypto = require('crypto');
const webpush = require('web-push');

// names that would collide with built-in object properties
const RESERVED = new Set(['__proto__', 'constructor', 'prototype']);

module.exports = ({ app, io, get, save, ipOf, isBanned, censor }) => {
  const users = () => {
    const u = get().users;
    return u && typeof u === 'object' ? u : (get().users = Object.create(null));
  };
  const find = n => (Object.prototype.hasOwnProperty.call(users(), n) ? users()[n] : null);
  const list = (u, field) => (Array.isArray(u[field]) ? u[field] : (u[field] = []));
  const drop = (arr, n) => arr.filter(x => x !== n);
  const dmKey = (a, b) => [a, b].sort().join('|');
  const unreadFrom = (me, n) => {
    const dms = get().dms, box = dms && dms[dmKey(me, n)];
    return (box && box.unread && box.unread[me]) || 0;
  };

  const secret = () => get().secret || (get().secret = crypto.randomBytes(32).toString('hex'));
  const vapid = () => get().vapid || (get().vapid = webpush.generateVAPIDKeys());
  const sign = v => crypto.createHmac('sha256', secret()).update(v).digest('base64url');
  const same = (a, b) => {
    const x = Buffer.from(String(a)), y = Buffer.from(String(b));
    return x.length === y.length && crypto.timingSafeEqual(x, y);
  };
  const token = n => {
    const v = `${n}.${find(n).id}.${Date.now() + 30 * 864e5}`;
    return `${v}.${sign(v)}`;
  };
  function verify(t) {
    const [n, id, exp, sig] = String(t || '').split('.');
    const u = n && find(n);
    return u && u.id === id && Number(exp) > Date.now() && same(sig || '', sign(`${n}.${id}.${exp}`)) ? n : null;
  }

  const scrypt = (p, salt) => crypto.scryptSync(p, salt, 32);
  const right = (u, p) => {
    if (!u || typeof u.salt !== 'string') return false;
    const expected = Buffer.from(String(u.hash || ''), 'hex');
    return expected.length === 32 && crypto.timingSafeEqual(scrypt(p, u.salt), expected);
  };

  const tries = new Map();
  const last = new Map();
  const cleanup = setInterval(() => {
    tries.clear();
    for (const [key, at] of last) if (Date.now() - at > 600e3) last.delete(key);
  }, 600e3);
  cleanup.unref();

  function entry(isNew) {
    return (req, res) => {
      const ip = ipOf(req.headers, req.socket.remoteAddress), cid = String(req.body.cid || '').slice(0, 64);
      const n = String(req.body.name || '').trim().toLowerCase(), p = String(req.body.pass || '');
      // only failed tries count, so several people on one WiFi are not locked out
      const fail = (code, error) => {
        tries.set(ip, (tries.get(ip) || 0) + 1);
        res.status(code).json({ error });
      };
      if ((tries.get(ip) || 0) >= 10) return res.status(429).json({ error: 'Too many tries. Wait 10 minutes.' });
      if (!/^[a-z0-9_]{3,16}$/.test(n) || RESERVED.has(n) || p.length < 8 || p.length > 72)
        return fail(400, 'Username: 3 to 16 letters, numbers or _. Password: 8 or more.');
      if (isBanned(ip, cid, n)) return fail(403, 'You are banned for now.');
      if (isNew) {
        if (find(n)) return fail(409, 'That username is taken.');
        if (censor(n) !== n) return fail(400, 'Choose another username.');
        const salt = crypto.randomBytes(16).toString('hex');
        users()[n] = {
          id: crypto.randomBytes(6).toString('hex'), salt, hash: scrypt(p, salt).toString('hex'),
          friends: [], requests: [], blocked: [], subs: [], createdAt: Date.now(),
        };
        save();
      } else if (!right(find(n), p)) return fail(401, 'Wrong username or password.');
      tries.delete(ip);
      res.json({ token: token(n) });
    };
  }
  app.post('/api/signup', entry(true));
  app.post('/api/login', entry(false));

  const auth = (req, res, next) => {
    req.me = verify(req.get('x-token'));
    if (!req.me || isBanned(ipOf(req.headers, req.socket.remoteAddress), '', req.me)) return res.sendStatus(401);
    next();
  };
  const online = n => [...io.of('/').sockets.values()].filter(s => s.data.user === n);
  const ping = (...names) => {
    for (const n of names) for (const s of online(n)) s.emit('friends');
  };

  app.get('/api/me', auth, (req, res) => {
    const u = find(req.me);
    res.json({
      name: req.me,
      requests: list(u, 'requests'),
      friends: list(u, 'friends').map(n => ({ name: n, online: online(n).length > 0, unread: unreadFrom(req.me, n) })),
      key: vapid().publicKey,
    });
  });

  app.post('/api/friend', auth, (req, res) => {
    const me = find(req.me), n = String(req.body.name || '').trim().toLowerCase(), them = find(n), act = req.body.action;
    if (!them || n === req.me) return res.status(404).json({ error: 'No such user.' });
    if (act === 'add') {
      if (!list(them, 'blocked').includes(req.me) && !list(them, 'friends').includes(req.me) && list(them, 'requests').length < 50)
        them.requests = [...drop(list(them, 'requests'), req.me), req.me];
      me.blocked = drop(list(me, 'blocked'), n);
    } else if (act === 'accept' && list(me, 'requests').includes(n)) {
      me.requests = drop(list(me, 'requests'), n);
      them.requests = drop(list(them, 'requests'), req.me);
      me.friends = [...drop(list(me, 'friends'), n), n];
      them.friends = [...drop(list(them, 'friends'), req.me), req.me];
    } else if (act === 'remove' || act === 'block') {
      me.friends = drop(list(me, 'friends'), n);
      me.requests = drop(list(me, 'requests'), n);
      them.friends = drop(list(them, 'friends'), req.me);
      them.requests = drop(list(them, 'requests'), req.me);
      if (act === 'block') me.blocked = [...drop(list(me, 'blocked'), n), n];
    } else return res.status(400).json({ error: 'Unknown action.' });
    save();
    ping(req.me, n);
    res.json({});
  });

  app.post('/api/delete-account', auth, (req, res) => {
    const me = req.me, all = users(), affected = new Set();
    for (const other of Object.values(all)) {
      if (!other || typeof other !== 'object') continue;
      for (const field of ['friends', 'requests', 'blocked']) if (Array.isArray(other[field])) {
        if (other[field].includes(me)) affected.add(other);
        other[field] = drop(other[field], me);
      }
    }
    delete all[me];
    if (get().dms) for (const key of Object.keys(get().dms)) if (key.split('|').includes(me)) delete get().dms[key];
    save();
    res.json({});
    // let affected friends refresh their lists right away
    for (const s of io.of('/').sockets.values()) {
      const u = s.data.user && find(s.data.user);
      if (u && affected.has(u)) s.emit('friends');
    }
    for (const s of online(me)) s.disconnect(true);
  });

  // only known push services, so nobody can make the server call other addresses
  const PUSH = /^https:\/\/([a-z0-9-]+\.)*(googleapis\.com|push\.services\.mozilla\.com|notify\.windows\.com|push\.apple\.com)\//;
  app.post('/api/subscribe', auth, (req, res) => {
    const sub = req.body.sub;
    if (!sub || typeof sub.endpoint !== 'string' || sub.endpoint.length > 1000 || !PUSH.test(sub.endpoint) ||
      typeof sub.keys?.p256dh !== 'string' || typeof sub.keys?.auth !== 'string') return res.sendStatus(400);
    const clean = { endpoint: sub.endpoint, keys: { p256dh: sub.keys.p256dh, auth: sub.keys.auth } };
    for (const u of Object.values(users())) if (u && Array.isArray(u.subs)) u.subs = u.subs.filter(x => x.endpoint !== clean.endpoint);
    const me = find(req.me);
    me.subs = [...list(me, 'subs'), clean].slice(-5);
    save();
    res.json({});
  });

  app.post('/api/unsubscribe', auth, (req, res) => {
    const endpoint = String(req.body.endpoint || '');
    const me = find(req.me);
    me.subs = list(me, 'subs').filter(x => x.endpoint !== endpoint);
    save();
    res.json({});
  });

  app.post('/api/notify', auth, (req, res) => {
    const n = String(req.body.name || ''), them = find(n), key = req.me + '>' + n;
    if (!them || !list(find(req.me), 'friends').includes(n)) return res.status(403).json({ error: 'Friends only.' });
    if (Date.now() - (last.get(key) || 0) < 600e3) return res.status(429).json({ error: 'Wait 10 minutes before notifying again.' });
    last.set(key, Date.now());
    for (const s of online(n)) s.emit('notify', req.me);
    const v = vapid();
    const options = {
      TTL: 3600,
      vapidDetails: {
        subject: process.env.VAPID_SUBJECT || process.env.RENDER_EXTERNAL_URL || 'mailto:admin@example.com',
        publicKey: v.publicKey,
        privateKey: v.privateKey,
      },
    };
    for (const sub of list(them, 'subs')) webpush.sendNotification(sub, JSON.stringify({ from: req.me }), options)
      .catch(e => {
        if (e.statusCode === 404 || e.statusCode === 410) {
          them.subs = list(them, 'subs').filter(x => x.endpoint !== sub.endpoint);
          save();
        }
      });
    res.json({});
  });

  return verify;
};
