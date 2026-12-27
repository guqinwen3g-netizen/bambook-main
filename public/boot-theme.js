// Paint the startup surface before module loading; freeze it through the entrance.
(() => {
  let saved;
  let preference;
  try {
    saved = localStorage.getItem('bambook.mist.boot-theme');
    const raw = localStorage.getItem('bambook.device.theme');
    const parsed = raw ? JSON.parse(raw) : null;
    if (parsed === 'dark' || parsed === 'light' || parsed === 'system') preference = parsed;
  } catch {}
  const requested = new URLSearchParams(location.search).get('theme');
  const system = matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
  const theme = requested === 'dark' || requested === 'light'
    ? requested
    : preference === 'system'
      ? system
      : preference || (saved === 'dark' || saved === 'light' ? saved : system);
  document.documentElement.dataset.mistBootTheme = theme;
  document.documentElement.style.colorScheme = theme;
  if (new URLSearchParams(location.search).get('intro') === '0') {
    document.documentElement.dataset.mistSkipIntro = 'true';
  }
})();
