(() => {
  const list = ['messenger', 'neon', 'light', 'dark'];
  const names = { messenger: 'Classic', neon: 'Neon', light: 'Light', dark: 'Dark' };
  function apply(name, remember) {
    if (!list.includes(name)) name = 'messenger';
    document.documentElement.dataset.theme = name;
    if (remember) try { localStorage.setItem('theme', name); } catch {}
    const next = names[list[(list.indexOf(name) + 1) % list.length]];
    for (const b of document.querySelectorAll('.look')) {
      b.title = names[name] + ' look — tap for ' + next;
      if (!b.hasAttribute('aria-label')) b.setAttribute('aria-label', 'Change look');
    }
  }
  for (const b of document.querySelectorAll('.look'))
    b.addEventListener('click', () => apply(list[(list.indexOf(document.documentElement.dataset.theme) + 1) % list.length], true));
  let saved = null;
  try { saved = localStorage.getItem('theme'); } catch {}
  apply(saved, false);
})();
