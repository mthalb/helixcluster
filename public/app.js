const $ = id => document.getElementById(id);
let cid = localStorage.getItem('cid');
if (!cid) { cid = Math.random().toString(36).slice(2) + Date.now().toString(36); localStorage.setItem('cid', cid); }
const socket = io({ auth: { cid } });
let mode = null, typingTimer;

function add(text, cls = 'sys', nick, from) {
  const d = document.createElement('div'); d.className = cls;
  if (nick) {
    const s = document.createElement('small'); s.textContent = nick + ' (tap to report)';
    s.onclick = () => { if (confirm('Report ' + nick + '?')) { socket.emit('report', 'group', from); add('Report sent'); } };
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
function home() { socket.emit('leave'); mode = null; $('chat').hidden = true; $('home').hidden = false; }
$('age').onchange = () => { $('one').disabled = $('grp').disabled = !$('age').checked; };
$('one').onclick = () => open('one');
$('grp').onclick = () => open('group');
$('back').onclick = home;
$('next').onclick = () => open('one');
$('block').onclick = () => { socket.emit('block'); open('one'); };
$('rep').onclick = () => { if (confirm('Report this person?')) { socket.emit('report', 'stranger'); $('rep').disabled = true; add('Report sent'); } };
$('f').onsubmit = e => {
  e.preventDefault();
  const t = $('text').value.trim(); if (!t) return;
  socket.emit('msg', t, ok => { if (ok) { add(t, 'm me'); $('text').value = ''; } else add('Message not sent'); });
};
$('text').oninput = () => socket.emit('typing');

socket.on('online', n => ($('on').textContent = n));
socket.on('waiting', () => ($('status').textContent = 'Looking for someone…'));
socket.on('matched', () => { $('log').replaceChildren(); $('status').textContent = 'Stranger'; $('block').disabled = $('rep').disabled = false; add('You are connected. Say hi.'); });
socket.on('joined', nick => add('You are ' + nick));
socket.on('count', n => ($('status').textContent = 'Group, ' + n + ' here'));
socket.on('msg', m => { if (!mode) return; if (mode === 'one') $('status').textContent = 'Stranger'; add(m.text, 'm', m.nick, m.from); });
socket.on('typing', () => { $('status').textContent = 'Stranger is typing…'; clearTimeout(typingTimer); typingTimer = setTimeout(() => { if ($('status').textContent.endsWith('typing…')) $('status').textContent = 'Stranger'; }, 1500); });
socket.on('left', () => { $('status').textContent = 'Stranger left'; $('block').disabled = true; add('Chat ended. Tap Next.'); });
const banned = () => { home(); document.body.textContent = 'You are banned for now.'; };
socket.on('banned', banned);
socket.on('connect_error', e => { if (e.message === 'banned') banned(); });
socket.on('disconnect', () => { if (mode) { $('status').textContent = 'Connection lost'; add('Tap Back and join again.'); } });
