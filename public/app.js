const $ = id => document.getElementById(id);
let cid = localStorage.getItem('cid');
if (!cid) { cid = Math.random().toString(36).slice(2) + Date.now().toString(36); localStorage.setItem('cid', cid); }
const socket = io({ auth: { cid, token: localStorage.getItem('token') } });
socket.on('notify', showNotify);
let mode = null, typingTimer;

let onReason;
function askReason(title, send) {
  onReason = send; $('why').reset(); $('whyTitle').textContent = title; $('report').showModal();
}
$('why').onsubmit = e => {
  if (e.submitter.value !== 'send') return;
  const note = $('note').value.trim();
  onReason($('reason').value + (note ? ': ' + note : ''));
};
let replyTo = '', clock;
function setReply(t) { replyTo = t.slice(0, 80); $('replying').hidden = !t; $('replyText').textContent = 'Replying to: ' + replyTo; }
function stopTimer() { clearInterval(clock); }
function startTimer() {
  stopTimer(); const start = Date.now();
  const tick = () => { const s = Math.floor((Date.now() - start) / 1000); $('timer').textContent = '⏱ ' + Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0'); };
  tick(); clock = setInterval(tick, 1000);
}
function add(text, cls = 'sys', nick, from, quote) {
  const d = document.createElement('div'); d.className = cls;
  if (nick) {
    const s = document.createElement('small'); s.textContent = nick + ' (tap to report)';
    s.onclick = () => askReason('Report ' + nick, reason => { socket.emit('report', reason, from); add('Report sent'); });
    d.append(s);
  }
  if (quote) { const q = document.createElement('q'); q.textContent = quote; d.append(q); }
  if (cls !== 'sys') d.onclick = e => { if (e.target.tagName === 'SMALL') return; setReply(text); $('text').focus(); };
  d.append(text); $('log').append(d);
  while ($('log').children.length > 100) $('log').firstChild.remove();
  $('log').scrollTop = $('log').scrollHeight;
}
function open(m) {
  mode = m; $('home').hidden = true; $('chat').hidden = false; $('log').replaceChildren();
  $('status').textContent = 'Connecting…'; stopTimer(); $('timer').textContent = ''; setReply('');
  $('next').hidden = $('block').hidden = $('rep').hidden = m === 'group';
  $('block').disabled = $('rep').disabled = true;
  socket.emit(m === 'group' ? 'group' : 'find');
}
function home() { stopTimer(); setReply(''); $('report').close(); socket.emit('leave'); mode = null; $('chat').hidden = true; $('home').hidden = false; }
$('noReply').onclick = () => setReply('');
$('fbOpen').onclick = () => { $('fbNote').textContent = ''; $('fb').showModal(); };
$('fbClose').onclick = () => $('fb').close();
$('fbSend').onclick = async () => {
  const text = $('fbText').value.trim(); if (!text) return ($('fbNote').textContent = 'Write something first.');
  const res = await fetch('/api/feedback', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ text }) }).catch(() => null);
  if (res?.ok) { $('fbText').value = ''; $('fbNote').textContent = 'Thank you! Sent.'; }
  else $('fbNote').textContent = res?.status === 429 ? 'Please wait a minute.' : 'Could not send. Try again.';
};
$('one').onclick = () => open('one');
$('grp').onclick = () => open('group');
$('back').onclick = home;
$('next').onclick = () => open('one');
$('block').onclick = () => { socket.emit('block'); open('one'); };
$('rep').onclick = () => askReason('Report this person', reason => { socket.emit('report', reason); $('rep').disabled = true; add('Report sent'); });
$('f').onsubmit = e => {
  e.preventDefault();
  const t = $('text').value.trim(); if (!t) return;
  const q = replyTo;
  socket.emit('msg', t, q, (ok, clean) => { if (ok) { add(clean, 'm me', null, null, q); $('text').value = ''; setReply(''); } else add('Message not sent'); });
};
$('text').oninput = () => socket.emit('typing');

socket.on('online', n => ($('on').textContent = n));
socket.on('waiting', () => ($('status').textContent = 'Looking for someone…'));
socket.on('matched', () => { $('report').close(); $('log').replaceChildren(); $('status').textContent = 'Stranger'; $('block').disabled = $('rep').disabled = false; add('You are connected. Say hi.'); setReply(''); startTimer(); });
socket.on('joined', nick => { add('You are ' + nick); startTimer(); });
socket.on('count', n => ($('status').textContent = 'Group, ' + n + ' here'));
socket.on('msg', m => { if (!mode) return; if (mode === 'one') $('status').textContent = 'Stranger'; add(m.text, 'm', m.nick, m.from, m.quote); });
socket.on('typing', () => { $('status').textContent = 'Stranger is typing…'; clearTimeout(typingTimer); typingTimer = setTimeout(() => { if ($('status').textContent.endsWith('typing…')) $('status').textContent = 'Stranger'; }, 1500); });
socket.on('left', () => { $('status').textContent = 'Stranger left'; $('block').disabled = true; stopTimer(); add('Chat ended. Tap Next.'); });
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
if (!localStorage.getItem('adult')) $('gate').showModal();
$('gate').oncancel = e => e.preventDefault();
$('enter').onclick = () => { localStorage.setItem('adult', '1'); $('gate').close(); };
socket.on('connect_error', e => { if (e.message === 'banned') banned(); });
socket.on('disconnect', () => { if (mode) { stopTimer(); $('status').textContent = 'Connection lost'; add('Tap Back and join again.'); } });
