const crypto = require('crypto'), webpush = require('web-push');
module.exports = ({ app, io, get, save, ipOf, isBanned, censor }) => {
  const users = () => (get().users = get().users || {});
  const find = n => Object.prototype.hasOwnProperty.call(users(), n) ? users()[n] : null;
  const secret = () => (get().secret = get().secret || crypto.randomBytes(32).toString('hex'));
  const vapid = () => (get().vapid = get().vapid || webpush.generateVAPIDKeys());
  const sign = v => crypto.createHmac('sha256', secret()).update(v).digest('base64url');
  const token = n => { const v = `${n}.${find(n).id}.${Date.now() + 30 * 864e5}`; return `${v}.${sign(v)}`; };
  function verify(t) {
    const [n, id, exp, sig] = String(t || '').split('.'), u = find(n);
    return u && u.id === id && exp > Date.now() && sig === sign(`${n}.${id}.${exp}`) ? n : null;
  }
  const scrypt = (p, salt) => crypto.scryptSync(p, salt, 32);
  const right = (u, p) => crypto.timingSafeEqual(scrypt(p, u.salt), Buffer.from(u.hash, 'hex'));
  const tries = new Map();
  setInterval(() => tries.clear(), 600e3);

  function entry(isNew) {
    return (req, res) => {
      const ip = ipOf(req.headers, req.socket.remoteAddress), cid = String(req.body.cid || '').slice(0, 64);
      const n = String(req.body.name || '').trim().toLowerCase(), p = String(req.body.pass || '');
      const fail = (code, error) => res.status(code).json({ error });
      tries.set(ip, (tries.get(ip) || 0) + 1);
      if (tries.get(ip) > 10) return fail(429, 'Too many tries. Wait 10 minutes.');
      if (!/^[a-z0-9_]{3,16}$/.test(n) || p.length < 8 || p.length > 72) return fail(400, 'Username: 3 to 16 letters, numbers or _. Password: 8 or more.');
      if (isBanned(ip, cid, n)) return fail(403, 'You are banned for now.');
      if (isNew) {
        if (find(n)) return fail(409, 'That username is taken.');
        if (censor(n) !== n) return fail(400, 'Choose another username.');
        const salt = crypto.randomBytes(16).toString('hex');
        users()[n] = { id: crypto.randomBytes(6).toString('hex'), salt, hash: scrypt(p, salt).toString('hex'), friends: [], requests: [], blocked: [], subs: [] };
        save();
      } else if (!find(n) || !right(find(n), p)) return fail(401, 'Wrong username or password.');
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
  app.get('/api/me', auth, (req, res) => {
    const u = find(req.me);
    res.json({ name: req.me, requests: u.requests, friends: u.friends.map(n => ({ name: n, online: online(n).length > 0 })), key: vapid().publicKey });
  });
  const drop = (list, n) => list.filter(x => x !== n);
  app.post('/api/friend', auth, (req, res) => {
    const me = find(req.me), n = String(req.body.name || '').trim().toLowerCase(), them = find(n), act = req.body.action;
    if (!them || n === req.me) return res.status(404).json({ error: 'No such user.' });
    if (act === 'add') {
      if (!them.blocked.includes(req.me) && !them.friends.includes(req.me) && them.requests.length < 50) them.requests = [...drop(them.requests, req.me), req.me];
      me.blocked = drop(me.blocked, n);
    } else if (act === 'accept' && me.requests.includes(n)) {
      me.requests = drop(me.requests, n); them.requests = drop(them.requests, req.me);
      me.friends = [...drop(me.friends, n), n]; them.friends = [...drop(them.friends, req.me), req.me];
    } else if (act === 'remove' || act === 'block') {
      me.friends = drop(me.friends, n); me.requests = drop(me.requests, n); them.friends = drop(them.friends, req.me); them.requests = drop(them.requests, req.me);
      if (act === 'block') me.blocked = [...drop(me.blocked, n), n];
    }
    save(); res.json({});
  });
  // only known push services, so nobody can make the server call other addresses
  const PUSH = /^https:\/\/([a-z0-9-]+\.)*(googleapis\.com|push\.services\.mozilla\.com|notify\.windows\.com|push\.apple\.com)\//;
  app.post('/api/subscribe', auth, (req, res) => {
    const sub = req.body.sub;
    if (!sub || !PUSH.test(sub.endpoint)) return res.sendStatus(400);
    for (const u of Object.values(users())) u.subs = u.subs.filter(x => x.endpoint !== sub.endpoint);
    find(req.me).subs = [...find(req.me).subs, sub].slice(-5);
    save(); res.json({});
  });
  app.post('/api/unsubscribe', auth, (req, res) => {
    find(req.me).subs = find(req.me).subs.filter(x => x.endpoint !== req.body.endpoint);
    save(); res.json({});
  });
  const last = new Map();
  app.post('/api/notify', auth, (req, res) => {
    const n = String(req.body.name || ''), them = find(n), key = req.me + '>' + n;
    if (!them || !find(req.me).friends.includes(n)) return res.status(403).json({ error: 'Friends only.' });
    if (Date.now() - (last.get(key) || 0) < 600e3) return res.status(429).json({ error: 'Wait 10 minutes before notifying again.' });
    last.set(key, Date.now());
    for (const s of online(n)) s.emit('notify', req.me);
    const v = vapid(), options = { TTL: 3600, vapidDetails: { subject: process.env.RENDER_EXTERNAL_URL || 'mailto:admin@example.com', publicKey: v.publicKey, privateKey: v.privateKey } };
    for (const sub of them.subs) webpush.sendNotification(sub, JSON.stringify({ from: req.me }), options)
      .catch(e => { if (e.statusCode === 404 || e.statusCode === 410) { them.subs = them.subs.filter(x => x !== sub); save(); } });
    res.json({});
  });
  return verify;
};
