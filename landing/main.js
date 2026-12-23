'use strict';
(function () {
  const release = window.BND_RELEASE_LINKS || {};
  function validStoreLink(value, platform) {
    if (typeof value !== 'string' || !value) return null;
    try {
      const url = new URL(value);
      if (url.protocol !== 'https:' || url.username || url.password || url.port) return null;
      if (platform === 'android' && url.hostname === 'play.google.com' &&
          url.pathname === '/store/apps/details' && /^[a-zA-Z0-9_.]+$/.test(url.searchParams.get('id') || '')) return url.href;
      if (platform === 'ios' && url.hostname === 'apps.apple.com' &&
          /\/app\/(?:[^/]+\/)?id\d+\/?$/.test(url.pathname)) return url.href;
    } catch (_) {}
    return null;
  }
  let live = 0;
  for (const platform of ['android', 'ios']) {
    const href = validStoreLink(release[platform], platform);
    if (!href) continue;
    const link = document.getElementById(platform + '-link');
    link.href = href; link.hidden = false;
    document.getElementById(platform + '-badge').hidden = true;
    document.getElementById(platform + '-status').textContent = 'Download available';
    live++;
  }
  if (live) {
    document.getElementById('hero-status').textContent = 'Download available';
    document.getElementById('release-description').textContent = live === 2
      ? 'Install Brand Next Door using your device’s official app store.'
      : 'Install Brand Next Door using the available store link. We’ll add the other platform when it is released.';
  }
})();
