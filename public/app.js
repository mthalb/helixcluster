const $ = id => document.getElementById(id);
let cid = localStorage.getItem('cid');
if (!cid) { cid = Math.random().toString(36).slice(2) + Date.now().toString(36); localStorage.setItem('cid', cid); }

const token = localStorage.getItem('token');
const socket = io({ auth: { cid, token } });
socket.on('notify', from => showNotify(from));

let mode = null, groupCount = 0, replyTo = '', typingTimer, clock, lastTyping = 0;
let dmWith = '', dmOnline = false, myName = null;

// ---------- small ui helpers ----------
let toastTimer;
function toast(text) {
  const el = $('toast');
  if (!el) return;
  el.textContent = text;
  el.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('show'), 2800);
}

const baseTitle = document.title;
let unread = 0;
document.addEventListener('visibilitychange', () => {
  if (!document.hidden && unread) { unread = 0; document.title = baseTitle; }
});
function markUnread() {
  if (!document.hidden) return;
  document.title = '(' + ++unread + ') ' + baseTitle;
}

function stopTimer() { clearInterval(clock); }
function startTimer() {
  stopTimer();
  const start = Date.now();
  const tick = () => {
    const s = Math.floor((Date.now() - start) / 1000);
    $('timer').textContent = Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0');
  };
  tick();
  clock = setInterval(tick, 1000);
}

function setReply(t) {
  replyTo = t.slice(0, 80);
  $('replying').hidden = !t;
  $('replyText').textContent = t ? 'Replying to: ' + replyTo : '';
}
function dmStatus() { return dmWith + ' · ' + (dmOnline ? 'online' : 'offline'); }
function statusText(t) {
  $('status').textContent = t ?? (mode === 'dm' ? dmStatus() : mode === 'group' ? 'Group, ' + groupCount + ' here' : 'Stranger');
}
function showTyping(who) {
  $('status').textContent = (who || 'Stranger') + ' is typing…';
  clearTimeout(typingTimer);
  typingTimer = setTimeout(() => {
    if ($('status').textContent.endsWith('typing…')) statusText();
  }, 1600);
}

// ---------- reporting ----------
let onReason;
function askReason(title, send) {
  onReason = send;
  $('why').reset();
  $('whyTitle').textContent = title;
  $('report').showModal();
}
$('why').onsubmit = e => {
  if (!e.submitter || e.submitter.value !== 'send') return;
  const note = $('note').value.trim();
  onReason($('reason').value + (note ? ': ' + note : ''));
};
function report(reason, id, done) {
  socket.emit('report', reason, id, ok => {
    toast(ok ? 'Report sent. Thank you for keeping Chirkut safe.' : 'Too many reports for now. Try again in a minute.');
    if (ok && done) done();
  });
}

// ---------- chat log ----------
function add(text, cls = 'sys', nick, from, quote) {
  const d = document.createElement('div');
  d.className = cls;
  if (nick) {
    const s = document.createElement('small');
    s.textContent = nick + ' · tap to report';
    s.onclick = e => { e.stopPropagation(); askReason('Report ' + nick, reason => report(reason, from)); };
    d.append(s);
  }
  if (quote) { const q = document.createElement('q'); q.textContent = quote; d.append(q); }
  // you can reply to other people's messages, not your own or system notes
  if (cls === 'm') d.onclick = () => { setReply(text); $('text').focus(); };
  d.append(text);
  $('log').append(d);
  while ($('log').children.length > 100) $('log').firstChild.remove();
  $('log').scrollTop = $('log').scrollHeight;
}

function open(m) {
  mode = m;
  groupCount = 0;
  $('home').hidden = true;
  $('chat').hidden = false;
  $('timer').hidden = false;
  $('log').replaceChildren();
  if ($('report').open) $('report').close();
  $('status').textContent = m === 'group' ? 'Joining the group…' : 'Finding someone…';
  stopTimer();
  $('timer').textContent = '';
  setReply('');
  $('next').hidden = m === 'group';
  // block/report stay out of the way until there is someone to use them on
  $('block').hidden = $('rep').hidden = true;
  $('block').disabled = $('rep').disabled = true;
  $('text').placeholder = m === 'group' ? 'Message the group' : 'Type a message';
  if (location.search) history.replaceState(null, '', '/');
  socket.emit(m === 'group' ? 'group' : 'find');
}

function openDm(name) {
  if (!token) { toast('Log in on the Friends page to chat privately with friends.'); return; }
  socket.emit('dm', name, res => {
    if (!res || res.error) {
      toast((res && res.error) || 'Could not open that chat.');
      if (mode === 'dm') home();
      return;
    }
    mode = 'dm';
    myName = res.me;
    dmWith = res.with;
    dmOnline = res.online;
    groupCount = 0;
    $('home').hidden = true;
    $('chat').hidden = false;
    $('log').replaceChildren();
    if ($('report').open) $('report').close();
    stopTimer();
    $('timer').hidden = true;
    setReply('');
    $('next').hidden = $('block').hidden = $('rep').hidden = true;
    $('block').disabled = $('rep').disabled = true;
    $('status').textContent = dmStatus();
    $('text').placeholder = 'Message ' + dmWith + ' privately';
    const past = res.history || [];
    for (const m of past) add(m.text, m.from === myName ? 'm me' : 'm', null, null, m.quote);
    if (!past.length) add('This is a private chat with ' + dmWith + '. Only the two of you can see it.');
    const url = '/?dm=' + encodeURIComponent(dmWith);
    if (location.pathname + location.search !== url) history.replaceState(null, '', url);
    $('log').scrollTop = $('log').scrollHeight;
  });
}

function home() {
  if (!$('chat')) return; // banned screen has replaced the page
  stopTimer();
  setReply('');
  const reportDialog = $('report');
  if (reportDialog && reportDialog.open) reportDialog.close();
  socket.emit('leave');
  mode = null;
  dmWith = '';
  dmOnline = false;
  $('chat').hidden = true;
  $('home').hidden = false;
  if (location.search) history.replaceState(null, '', '/');
}

// ---------- actions ----------
$('noReply').onclick = () => setReply('');
$('fbOpen').onclick = () => { $('fbNote').textContent = ''; $('fb').showModal(); };
$('fbClose').onclick = () => $('fb').close();
$('fbSend').onclick = async () => {
  const text = $('fbText').value.trim();
  if (!text) return ($('fbNote').textContent = 'Write something first.');
  const res = await fetch('/api/feedback', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ text }) }).catch(() => null);
  if (res?.ok) { $('fbText').value = ''; $('fbNote').textContent = 'Thank you! Sent.'; }
  else $('fbNote').textContent = res?.status === 429 ? 'Please wait a minute.' : 'Could not send. Try again.';
};
$('one').onclick = () => open('one');
$('grp').onclick = () => open('group');
$('back').onclick = home;
$('next').onclick = () => open('one');
$('block').onclick = () => {
  socket.emit('block');
  open('one');
  toast('Blocked. You won’t be matched with them again.');
};
$('rep').onclick = () => askReason('Report this person', reason => report(reason, undefined, () => { $('rep').disabled = true; }));

const SEND_ERRORS = {
  slow: 'Slow down a little — too many messages at once.',
  link: 'Links, emails and phone numbers are not allowed here.',
  ended: 'This chat has ended. Tap Next to meet someone new.',
};
function send() {
  const t = $('text').value.trim();
  if (!t) return;
  const q = replyTo;
  const done = (ok, info) => {
    if (ok) {
      add(typeof info === 'string' ? info : info.text, 'm me', null, null, q);
      $('text').value = '';
      setReply('');
    } else toast(SEND_ERRORS[info] || 'Message not sent.');
  };
  if (mode === 'dm') socket.emit('dm-msg', t, q, done);
  else socket.emit('msg', t, q, done);
}
$('f').onsubmit = e => { e.preventDefault(); send(); };
$('text').addEventListener('keydown', e => {
  if (e.key !== 'Enter') return;
  if (e.isComposing || e.keyCode === 229) return; // an IME is finishing a word, let it confirm first
  e.preventDefault();
  send();
});
$('text').oninput = () => {
  if (Date.now() - lastTyping < 700) return;
  lastTyping = Date.now();
  socket.emit(mode === 'dm' ? 'dm-typing' : 'typing');
};

// ---------- socket events ----------
socket.on('online', n => { $('on').textContent = n; });
socket.on('waiting', () => { $('status').textContent = 'Looking for someone…'; });
socket.on('matched', () => {
  if ($('report').open) $('report').close();
  $('log').replaceChildren();
  $('status').textContent = 'Stranger';
  $('block').disabled = $('rep').disabled = false;
  $('block').hidden = $('rep').hidden = false;
  add('You are connected. Say hi.');
  setReply('');
  startTimer();
});
socket.on('joined', nick => { add('You are ' + nick + '. Say hi to the group.'); startTimer(); });
socket.on('count', n => {
  groupCount = n;
  if (mode === 'group' && !$('status').textContent.endsWith('typing…')) statusText();
});
socket.on('sys', text => { if (mode === 'group') add(text); });
socket.on('msg', m => {
  if (!mode) return;
  if (mode === 'one') $('status').textContent = 'Stranger';
  add(m.text, 'm', m.nick, m.from, m.quote);
  markUnread();
});
socket.on('typing', nick => { if (mode) showTyping(nick); });
socket.on('left', () => {
  $('status').textContent = 'Stranger left';
  $('block').disabled = true;
  stopTimer();
  add('Chat ended. Tap Next, or report them if something was wrong.');
});

socket.on('dm-msg', m => {
  if (mode !== 'dm') return;
  add(m.text, m.from === myName ? 'm me' : 'm', null, null, m.quote);
  markUnread();
});
socket.on('dm-typing', name => { if (mode === 'dm' && name === dmWith) showTyping(name); });
socket.on('dm-online', name => {
  if (mode !== 'dm' || name !== dmWith) return;
  dmOnline = true;
  if (!$('status').textContent.endsWith('typing…')) statusText();
});
socket.on('dm-left', name => {
  if (mode !== 'dm' || name !== dmWith) return;
  const wasOnline = dmOnline;
  dmOnline = false;
  statusText();
  if (wasOnline) add(name + ' left. New messages will wait for them.', 'sys');
});
socket.on('dm-ping', m => {
  if (mode === 'dm' && m.from === dmWith) return;
  showNotify(m.from, { label: m.from + ': ' + m.text, href: '/?dm=' + encodeURIComponent(m.from) });
});

let pendingDm = new URLSearchParams(location.search).get('dm');
socket.on('connect', () => {
  if (!pendingDm) return;
  const name = pendingDm;
  pendingDm = null;
  openDm(name);
});

const banned = () => {
  home();
  const main = document.createElement('main'), make = (tag, text, parent = main) => { const e = document.createElement(tag); e.textContent = text; parent.append(e); return e; };
  make('h2', 'You are banned for now');
  const open = make('button', 'Contact us to get unbanned');
  open.className = 'go';
  open.onclick = () => {
    open.hidden = true;
    const box = make('textarea', ''); box.maxLength = 300; box.rows = 4; box.placeholder = 'Why should we unban you?';
    const send = make('button', 'Send request'), note = make('p', '');
    send.onclick = async () => {
      if (!box.value.trim()) return (note.textContent = 'Write a message first.');
      send.disabled = true;
      const res = await fetch('/api/appeal', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ cid, text: box.value }) }).catch(() => null);
      if (res?.ok) note.textContent = 'Request sent. An admin will check it.';
      else if (res?.status === 409) note.textContent = 'You already sent a request. Please wait.';
      else { note.textContent = 'Could not send. Reload and try again.'; send.disabled = false; }
    };
  };
  document.body.replaceChildren(main);
};
socket.on('banned', banned);
socket.on('warn', () => add('Warning: people reported you. Be kind, or you will be banned.'));

// ---------- connection ----------
let lastErr = '', lastErrAt = 0;
socket.on('connect_error', e => {
  if (e.message === 'banned') return banned();
  const msg = e.message === 'busy'
    ? 'Too many chats are open on this network. Close another tab and try again.'
    : 'Can’t reach the server. Checking your connection…';
  if (msg === lastErr && Date.now() - lastErrAt < 4000) return;
  lastErr = msg;
  lastErrAt = Date.now();
  if (mode) $('status').textContent = 'Not connected';
  toast(msg);
});
socket.on('disconnect', () => {
  if (!mode) return;
  stopTimer();
  $('status').textContent = 'Connection lost — reconnecting…';
});
socket.io.on('reconnect', () => {
  if (!mode) return;
  toast('Back online. Rejoining…');
  if (mode === 'dm') { if (dmWith) openDm(dmWith); } else open(mode);
});

// ---------- age gate ----------
if (!localStorage.getItem('adult')) $('gate').showModal();
$('gate').oncancel = e => e.preventDefault();
$('enter').onclick = () => { localStorage.setItem('adult', '1'); $('gate').close(); };
