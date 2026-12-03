/**
 * Desktop browser redirect: route non-PWA desktop visitors from / to /web/.
 * Mobile/tablet browsers and installed standalone PWAs stay on / (PWA UI).
 */
(function () {
    if (typeof window === 'undefined' || typeof navigator === 'undefined') return;
    var path = window.location.pathname || '/';
    if (path !== '/' && path !== '/index.html') return;

    var search = window.location.search || '';
    if (search.indexOf('mode=pwa') !== -1) return;

    var standalone = (window.matchMedia && window.matchMedia('(display-mode: standalone)').matches)
        || window.navigator.standalone === true;
    if (standalone) return;

    var ua = navigator.userAgent || '';
    var isMobileUa = /Android|webOS|iPhone|iPad|iPod|BlackBerry|IEMobile|Opera Mini|Mobile|Tablet/i.test(ua);
    var isIpadDesktopMode = navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1;
    var isUaDataMobile = !!(navigator.userAgentData && navigator.userAgentData.mobile);

    if (isMobileUa || isIpadDesktopMode || isUaDataMobile) return;

    window.location.replace('/web/' + search + (window.location.hash || ''));
})();
