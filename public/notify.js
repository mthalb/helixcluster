function showNotify(from, opts) {
  const o = opts || {};
  document.getElementById('chirkut-notify')?.remove();
  const a = document.createElement('a');
  a.id = 'chirkut-notify';
  a.className = 'notify';
  a.href = o.href || ('/?dm=' + encodeURIComponent(from));
  a.textContent = o.label || (from + ' wants to chat — tap to open');
  document.body.append(a);
  setTimeout(() => a.remove(), 10000);
  try {
    const ctx = new (window.AudioContext || window.webkitAudioContext)();
    const osc = ctx.createOscillator(), gain = ctx.createGain();
    gain.gain.value = 0.04;
    osc.frequency.value = 660;
    osc.connect(gain).connect(ctx.destination);
    osc.start();
    osc.stop(ctx.currentTime + 0.15);
  } catch {}
}
