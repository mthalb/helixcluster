(() => {
  const list = ['messenger', 'neon', 'light', 'dark'];
  function set(name) {
    if (!list.includes(name)) name = 'messenger';
    document.documentElement.dataset.theme = name;
    localStorage.setItem('theme', name);
  }
  for (const b of document.querySelectorAll('.look'))
    b.onclick = () => set(list[(list.indexOf(document.documentElement.dataset.theme) + 1) % list.length]);
  set(localStorage.getItem('theme'));
})();
