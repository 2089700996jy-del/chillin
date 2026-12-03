/**
 * Pre-paint theme initializer for /web/ (external script to comply with strict CSP).
 */
(function () {
    var mode = 'auto';
    try {
        mode = localStorage.getItem('chillin_theme') || 'auto';
    } catch (_) {
        mode = 'auto';
    }
    var dark = mode === 'dark'
        || (mode !== 'light' && window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches);
    document.documentElement.setAttribute('data-theme', dark ? 'dark' : 'light');
    var meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.setAttribute('content', dark ? '#0c0c0e' : '#f2f1ed');
})();
