// Runs before the stylesheet loads, so the first paint is already right: a theme the person chose
// in Settings goes on <html> as data-theme. With no choice the page follows the system by itself.
// A plain script file on purpose: the page allows no inline script, and a module would run late.
// Browsers may keep this file for a year. To change it, save it under a new name (theme.v2.js).
(function () {
  try {
    const theme = localStorage.getItem('mypi.theme');
    if (theme === 'light' || theme === 'dark') document.documentElement.dataset.theme = theme;
  } catch {
    // No storage in this browser: follow the system.
  }
})();
