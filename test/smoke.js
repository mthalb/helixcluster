const { spawn } = require('child_process');
const path = require('path');
const { io } = require('socket.io-client');

const PORT = 3199, BASE = 'http://127.0.0.1:' + PORT, ADMIN = 'smoke-test-pass';
let fails = 0;
const ok = (cond, label, extra = '') => {
  if (!cond) fails++;
  console.log((cond ? 'PASS ' : 'FAIL ') + label + (cond || !extra ? '' : ' -> ' + extra));
};
const sleep = ms => new Promise(r => setTimeout(r, ms));
const api = async (url, { body, token, pass } = {}) => {
  const res = await fetch(BASE + url, {
    method: body !== undefined ? 'POST' : 'GET',
    headers: { 'content-type': 'application/json', ...(token ? { 'x-token': token } : {}), ...(pass ? { 'x-pass': pass } : {}) },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => null);
  return { status: res.status, data, headers: res.headers };
};
const connect = (cid, token) => new Promise((resolve, reject) => {
  const s = io(BASE, { auth: { cid, ...(token ? { token } : {}) }, reconnection: false, transports: ['websocket'] });
  s.on('connect', () => resolve(s));
  s.on('connect_error', e => reject(new Error(e.message)));
  setTimeout(() => reject(new Error('connect timeout')), 3000);
});
const once = (s, ev, ms = 1500) => new Promise((resolve, reject) => {
  const t = setTimeout(() => { s.off(ev, h); reject(new Error('timeout ' + ev)); }, ms);
  const h = (...a) => { clearTimeout(t); s.off(ev, h); resolve(a); };
  s.on(ev, h);
});
const emit = (s, ev, ...a) => new Promise(r => s.emit(ev, ...a, (...x) => r(x)));

async function test() {
  // ---------- http basics ----------
  const health = await api('/healthz');
  ok(health.status === 200 && health.data.ok === true && health.data.online >= 0, 'health endpoint');
  ok(health.headers.get('x-content-type-options') === 'nosniff', 'nosniff header');
  ok((health.headers.get('content-security-policy') || '').includes("default-src 'self'"), 'CSP header');
  ok(health.headers.get('x-powered-by') === null, 'x-powered-by hidden');

  const alice = await api('/api/signup', { body: { name: 'alice', pass: 'password123', cid: 'cid-alice-00001' } });
  ok(alice.status === 200 && alice.data.token, 'signup alice');
  const proto = await api('/api/signup', { body: { name: '__proto__', pass: 'password123', cid: 'cid-evil-00001' } });
  ok(proto.status === 400, 'reserved username rejected', proto.status);

  let repeated = true;
  for (let i = 0; i < 12; i++) {
    const r = await api('/api/login', { body: { name: 'alice', pass: 'password123', cid: 'cid-alice-00001' } });
    if (r.status !== 200) repeated = false;
  }
  ok(repeated, 'successful logins do not trigger lockout');
  const wrong = await api('/api/login', { body: { name: 'alice', pass: 'nope-nope', cid: 'cid-alice-00001' } });
  ok(wrong.status === 401, 'wrong password rejected');

  const bob = await api('/api/signup', { body: { name: 'bob', pass: 'password123', cid: 'cid-bob-000001' } });
  ok(bob.status === 200 && bob.data.token, 'signup bob');
  const me = await api('/api/me', { token: bob.data.token });
  ok(me.status === 200 && me.data.name === 'bob' && Array.isArray(me.data.friends), 'me endpoint');

  // ---------- friends ----------
  const add = await api('/api/friend', { token: alice.data.token, body: { name: 'bob', action: 'add' } });
  ok(add.status === 200, 'friend request');
  const bobMe = await api('/api/me', { token: bob.data.token });
  ok(bobMe.data.requests.includes('alice'), 'request appears for bob');
  const accept = await api('/api/friend', { token: bob.data.token, body: { name: 'alice', action: 'accept' } });
  ok(accept.status === 200, 'accept request');
  const aliceMe = await api('/api/me', { token: alice.data.token });
  ok(aliceMe.data.friends.some(f => f.name === 'bob'), 'friends list updated');
  const n1 = await api('/api/notify', { token: alice.data.token, body: { name: 'bob' } });
  ok(n1.status === 200, 'notify friend');
  const n2 = await api('/api/notify', { token: alice.data.token, body: { name: 'bob' } });
  ok(n2.status === 429, 'notify rate limited');

  const carol = await api('/api/signup', { body: { name: 'carol', pass: 'password123', cid: 'cid-carol-00001' } });
  await api('/api/friend', { token: bob.data.token, body: { name: 'carol', action: 'add' } });
  await api('/api/friend', { token: carol.data.token, body: { name: 'bob', action: 'accept' } });
  const del = await api('/api/delete-account', { token: carol.data.token, body: {} });
  ok(del.status === 200, 'delete account');
  const carolLogin = await api('/api/login', { body: { name: 'carol', pass: 'password123', cid: 'cid-carol-00001' } });
  ok(carolLogin.status === 401, 'deleted account cannot log in');
  const bobMe2 = await api('/api/me', { token: bob.data.token });
  ok(!bobMe2.data.friends.some(f => f.name === 'carol'), 'deleted account removed from friends');

  // ---------- sockets ----------
  const A = await connect('cid-socket-aaaa1');
  const B = await connect('cid-socket-bbbb2');
  const matchedA = once(A, 'matched');
  const matchedB = once(B, 'matched');
  A.emit('find');
  await once(A, 'waiting');
  B.emit('find');
  await Promise.all([matchedA, matchedB]);
  ok(true, 'strangers matched');

  const gotMsg = once(B, 'msg');
  const ack = await emit(A, 'msg', 'hello  fuck you', '');
  const [payload] = await gotMsg;
  ok(ack[0] === true && payload.text.includes('****') && !payload.text.includes('fuck'), 'message censored and delivered', JSON.stringify(payload));
  const link = await emit(A, 'msg', 'call me 01712345678', '');
  ok(link[0] === false && link[1] === 'link', 'phone number blocked', JSON.stringify(link));
  const typing = once(B, 'typing');
  A.emit('typing');
  await typing;
  ok(true, 'typing relayed');
  const quoteMsg = once(B, 'msg');
  await emit(A, 'msg', 'quoted reply', 'first');
  const [quotePayload] = await quoteMsg;
  ok(quotePayload.quote === 'first', 'reply quote delivered');

  const reportAck = await emit(A, 'report', 'Spam or scam', null);
  ok(reportAck[0] === true, 'report accepted');

  A.emit('block');
  await once(B, 'left', 1500).catch(() => {});
  B.emit('find');
  await once(B, 'waiting', 1500).catch(() => {});
  A.emit('find');
  const rematch = await Promise.race([once(A, 'matched', 600), Promise.resolve(null)]);
  ok(rematch === null, 'blocked pair not rematched');
  A.emit('leave'); B.emit('leave');

  // ---------- group ----------
  const C = await connect('cid-socket-cccc3');
  const D = await connect('cid-socket-dddd4');
  const joined = once(C, 'joined');
  C.emit('group');
  await joined;
  const sys = once(C, 'sys');
  const cCount = new Promise(resolve => {
    const h = n => { if (n === 2) { C.off('count', h); resolve(n); } };
    C.on('count', h);
  });
  D.emit('group');
  const count = await cCount;
  const [sysText] = await sys;
  ok(count === 2, 'group count updated', count);
  ok(/joined$/.test(sysText), 'group join notice', sysText);
  const groupMsg = once(C, 'msg');
  await emit(D, 'msg', 'hi group', '');
  const [gm] = await groupMsg;
  ok(gm.nick && /^Guest \d{4}$/.test(gm.nick) && gm.text === 'hi group', 'group message with nick', JSON.stringify(gm));
  const groupReport = await emit(C, 'report', 'Spam or scam', gm.from);
  ok(groupReport[0] === true, 'report group member');
  const cLeft = once(D, 'sys');
  C.emit('leave');
  const [leftText] = await cLeft;
  ok(/left$/.test(leftText), 'group leave notice', leftText);

  // ---------- private chat between friends ----------
  const E = await connect('cid-socket-eeee5', alice.data.token);
  const F = await connect('cid-socket-ffff6', bob.data.token);
  const guestDm = await new Promise(r => C.emit('dm', 'alice', r));
  ok(!guestDm.ok && /friends/i.test(guestDm.error), 'guests cannot open private chats', JSON.stringify(guestDm));
  const ravi = await api('/api/signup', { body: { name: 'ravi', pass: 'password123', cid: 'cid-ravi-000001' } });
  const G = await connect('cid-socket-gggg7', ravi.data.token);
  const notFriend = await new Promise(r => G.emit('dm', 'alice', r));
  ok(!notFriend.ok && /friends/i.test(notFriend.error), 'private chat is friends only', JSON.stringify(notFriend));

  const dm1 = await new Promise(r => E.emit('dm', 'bob', r));
  ok(dm1.ok && dm1.with === 'bob' && dm1.me === 'alice' && Array.isArray(dm1.history), 'open private chat', JSON.stringify(dm1));
  const ping = once(F, 'dm-ping');
  const dmAck = await emit(E, 'dm-msg', 'secret hello', '');
  ok(dmAck[0] === true && dmAck[1].text === 'secret hello' && dmAck[1].from === 'alice', 'send private message', JSON.stringify(dmAck));
  const [pingPayload] = await ping;
  ok(pingPayload.from === 'alice' && pingPayload.text === 'secret hello', 'friend gets private message ping', JSON.stringify(pingPayload));
  const bobFriends1 = await api('/api/me', { token: bob.data.token });
  ok(bobFriends1.data.friends.find(f => f.name === 'alice').unread === 1, 'unread count rises for friends', JSON.stringify(bobFriends1.data.friends));

  const dm2 = await new Promise(r => F.emit('dm', 'alice', r));
  ok(dm2.ok && dm2.history.length === 1 && dm2.history[0].text === 'secret hello', 'history loads when friend opens chat', JSON.stringify(dm2.history));
  const bobFriends2 = await api('/api/me', { token: bob.data.token });
  ok(bobFriends2.data.friends.find(f => f.name === 'alice').unread === 0, 'unread clears on open');

  const live = once(F, 'dm-msg');
  await emit(E, 'dm-msg', 'are you there?', '');
  const [liveMsg] = await live;
  ok(liveMsg.text === 'are you there?' && liveMsg.from === 'alice', 'private message delivered live', JSON.stringify(liveMsg));
  const back = once(E, 'dm-msg');
  await emit(F, 'dm-msg', 'yes, privately', '');
  const [backMsg] = await back;
  ok(backMsg.from === 'bob' && backMsg.text === 'yes, privately', 'friend can reply privately', JSON.stringify(backMsg));
  const dmTyping = once(F, 'dm-typing');
  E.emit('dm-typing');
  ok((await dmTyping)[0] === 'alice', 'private typing indicator');
  const blockedDm = await emit(E, 'dm-msg', 'call 01712345678', '');
  ok(blockedDm[0] === false && blockedDm[1] === 'link', 'private chat still blocks phone numbers');

  const leftNotice = once(E, 'dm-left');
  F.emit('leave');
  ok((await leftNotice)[0] === 'bob', 'private chat leave notice');
  const dm3 = await new Promise(r => E.emit('dm', 'bob', r));
  ok(dm3.history.length === 3 && dm3.history[2].from === 'bob', 'history keeps both sides', JSON.stringify(dm3.history));
  E.emit('leave');
  for (const s of [E, F, G]) s.disconnect();

  // ---------- admin ----------
  const noPass = await api('/api/admin');
  ok(noPass.status === 401, 'admin requires password');
  const admin = await api('/api/admin', { pass: ADMIN });
  ok(admin.status === 200 && Array.isArray(admin.data.appeals) && admin.data.reports.length > 0, 'admin payload');

  const report = admin.data.reports[0];
  const ban = await api('/api/ban', { pass: ADMIN, body: { id: report.id, hours: 1 } });
  ok(ban.status === 200, 'ban from report');
  const afterBan = await api('/api/admin', { pass: ADMIN });
  ok(afterBan.data.bans.length >= 1, 'active ban listed');
  const appeal = await api('/api/appeal', { body: { cid: 'cid-socket-dddd4', text: 'sorry' } });
  ok(appeal.status === 200, 'appeal accepted', appeal.status);
  const withAppeal = await api('/api/admin', { pass: ADMIN });
  ok(withAppeal.data.appeals.length >= 1, 'appeal visible to admin');
  for (const b of withAppeal.data.bans) await api('/api/unban', { pass: ADMIN, body: { id: b.id } });
  const finalBans = await api('/api/admin', { pass: ADMIN });
  ok(finalBans.data.bans.length === 0, 'unban works');
  ok(finalBans.data.appeals.length === 0, 'appeal cleared with ban');

  for (const s of [A, B, C, D]) s.disconnect();
  await sleep(200);
}

(async () => {
  const child = spawn(process.execPath, ['server.js'], {
    cwd: path.join(__dirname, '..'),
    env: { ...process.env, PORT: String(PORT), ADMIN_PASSWORD: ADMIN, MONGODB_URI: '' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let log = '';
  child.stdout.on('data', d => { log += d; });
  child.stderr.on('data', d => { log += d; });
  try {
    for (let i = 0; i < 50; i++) {
      await sleep(100);
      try { if ((await fetch(BASE + '/healthz')).ok) break; } catch {}
    }
    await test();
  } catch (e) {
    fails++;
    console.error('TEST CRASH', e, '\n--- server log ---\n' + log);
  } finally {
    child.kill('SIGTERM');
    await sleep(300);
    if (!child.killed) child.kill('SIGKILL');
  }
  console.log(fails ? '\n' + fails + ' check(s) failed' : '\nAll smoke checks passed');
  process.exit(fails ? 1 : 0);
})();
