(() => {
  const list = ['messenger', 'neon', 'light', 'dark'];
  const pick = document.getElementById('theme');
  function set(name) {
    if (!list.includes(name)) name = 'messenger';
    document.documentElement.dataset.theme = name;
    pick.value = name;
    localStorage.setItem('theme', name);
  }
  pick.onchange = () => set(pick.value);
  document.getElementById('look').onclick = () => set(list[(list.indexOf(pick.value) + 1) % list.length]);
  set(localStorage.getItem('theme'));
})();
