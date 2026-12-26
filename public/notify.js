function showNotify(from) {
  const d = document.createElement('a'); d.href = 'friends.html'; d.textContent = '🔔 ' + from + ' wants to chat';
  d.style.cssText = 'position:fixed;top:12px;left:12px;right:12px;z-index:20;padding:14px;border-radius:14px;background:#111;color:#fff;text-align:center';
  document.body.append(d); setTimeout(() => d.remove(), 8000);
  try { const a = new AudioContext(), o = a.createOscillator(); o.connect(a.destination); o.start(); o.stop(a.currentTime + 0.15); } catch {}
}
