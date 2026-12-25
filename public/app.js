const $ = id => document.getElementById(id);
let cid = localStorage.getItem('cid');
if (!cid) { cid = Math.random().toString(36).slice(2) + Date.now().toString(36); localStorage.setItem('cid', cid); }
const socket = io({ auth: { cid } });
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
function add(text, cls = 'sys', nick, from) {
  const d = document.createElement('div'); d.className = cls;
  if (nick) {
    const s = document.createElement('small'); s.textContent = nick + ' (tap to report)';
    s.onclick = () => askReason('Report ' + nick, reason => { socket.emit('report', reason, from); add('Report sent'); });
    d.append(s);
  }
  d.append(text); $('log').append(d);
  while ($('log').children.length > 100) $('log').firstChild.remove();
  $('log').scrollTop = $('log').scrollHeight;
}
function open(m) {
  mode = m; $('home').hidden = true; $('chat').hidden = false; $('log').replaceChildren();
  $('status').textContent = 'Connecting…';
  $('next').hidden = $('block').hidden = $('rep').hidden = m === 'group';
  $('block').disabled = $('rep').disabled = true;
  socket.emit(m === 'group' ? 'group' : 'find');
}
function home() { $('report').close(); socket.emit('leave'); mode = null; $('chat').hidden = true; $('home').hidden = false; }
$('one').onclick = () => open('one');
$('grp').onclick = () => open('group');
$('back').onclick = home;
$('next').onclick = () => open('one');
$('block').onclick = () => { socket.emit('block'); open('one'); };
$('rep').onclick = () => askReason('Report this person', reason => { socket.emit('report', reason); $('rep').disabled = true; add('Report sent'); });
$('f').onsubmit = e => {
  e.preventDefault();
  const t = $('text').value.trim(); if (!t) return;
  socket.emit('msg', t, ok => { if (ok) { add(t, 'm me'); $('text').value = ''; } else add('Message not sent'); });
};
$('text').oninput = () => socket.emit('typing');

socket.on('online', n => ($('on').textContent = n));
socket.on('waiting', () => ($('status').textContent = 'Looking for someone…'));
socket.on('matched', () => { $('report').close(); $('log').replaceChildren(); $('status').textContent = 'Stranger'; $('block').disabled = $('rep').disabled = false; add('You are connected. Say hi.'); });
socket.on('joined', nick => add('You are ' + nick));
socket.on('count', n => ($('status').textContent = 'Group, ' + n + ' here'));
socket.on('msg', m => { if (!mode) return; if (mode === 'one') $('status').textContent = 'Stranger'; add(m.text, 'm', m.nick, m.from); });
socket.on('typing', () => { $('status').textContent = 'Stranger is typing…'; clearTimeout(typingTimer); typingTimer = setTimeout(() => { if ($('status').textContent.endsWith('typing…')) $('status').textContent = 'Stranger'; }, 1500); });
socket.on('left', () => { $('status').textContent = 'Stranger left'; $('block').disabled = true; add('Chat ended. Tap Next.'); });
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
socket.on('connect_error', e => { if (e.message === 'banned') banned(); });
socket.on('disconnect', () => { if (mode) { $('status').textContent = 'Connection lost'; add('Tap Back and join again.'); } });
