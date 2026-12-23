'use strict';
const assert = require('node:assert/strict');
const { test } = require('node:test');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const root = path.resolve(__dirname, '../..');
const read = file => fs.readFileSync(path.join(root, file), 'utf8');
const html = read('landing/index.html');
const js = read('landing/main.js');
const config = JSON.parse(read('firebase.landing.json'));

function evaluate(release, useDefaultConfig = false) {
  const ids = ['android-link','ios-link','android-badge','ios-badge','android-status','ios-status','hero-status','release-description'];
  const elements = Object.fromEntries(ids.map(id => [id, { hidden: id.endsWith('-link'), textContent: id === 'hero-status' ? 'Public release coming soon' : '' }]));
  const context = vm.createContext({ window: { BND_RELEASE_LINKS: release }, URL,
    document: { getElementById(id) { assert(ids.includes(id)); return elements[id]; } } });
  if (useDefaultConfig) vm.runInContext(read('landing/release-links.js'), context);
  vm.runInContext(js, context);
  return elements;
}
test('page has honest pre-release status, correct local assets, and functional app availability anchors', () => {
  assert.match(html, /Public release coming soon/);
  assert.match(html, /Public download links will be added here when the app is officially released/);
  assert.match(html, /id="get-app"/);
  assert.match(html, /href="#get-app"/);
  assert.match(html, /<html lang="en">/);
  assert.match(html, /name="viewport"/);
  assert.match(html, /<img src="\/logo.png"[^>]*alt="Brand Next Door/);
  for (const file of ['landing/logo.png','landing/styles.css','landing/release-links.js','landing/main.js'])
    assert(fs.statSync(path.join(root,file)).isFile());
  assert(!html.includes('google-services.json'));
});
test('hosting target uses only the dedicated public static directory and strict headers', () => {
  assert.equal(config.hosting.target,'brandnextdoor-landing');
  assert.equal(config.hosting.public,'landing');
  assert.deepEqual(Object.keys(config),['hosting']);
  assert(!JSON.stringify(config).includes('functions'));
  assert.match(JSON.stringify(config),/connect-src 'none'/);
  assert.match(JSON.stringify(config),/frame-ancestors 'none'/);
});
test('default release configuration keeps both store links hidden with coming-soon status', () => {
  const e=evaluate(undefined,true);
  assert.equal(e['android-link'].hidden,true);
  assert.equal(e['ios-link'].hidden,true);
  assert.equal(e['hero-status'].textContent,'Public release coming soon');
});
test('future verified store listing activates only its corresponding store button', () => {
  const e=evaluate({android:'https://play.google.com/store/apps/details?id=com.test.app',ios:''});
  assert.equal(e['android-link'].hidden,false);
  assert.equal(e['android-link'].href,'https://play.google.com/store/apps/details?id=com.test.app');
  assert.equal(e['ios-link'].hidden,true);
  assert.equal(e['android-badge'].hidden,true);
  assert.equal(e['hero-status'].textContent,'Download available');
  assert.match(e['release-description'].textContent,/other platform/);
  const both=evaluate({android:'https://play.google.com/store/apps/details?id=com.test.app',ios:'https://apps.apple.com/ca/app/test/id12345'});
  assert.equal(both['ios-link'].hidden,false);
  assert.equal(both['ios-link'].href,'https://apps.apple.com/ca/app/test/id12345');
});
test('unsafe or non-store URLs do not expose download buttons', () => {
  for (const android of ['javascript:alert(1)','https://play.google.com.evil.example/store/apps/details?id=com.test.app',
    'http://play.google.com/store/apps/details?id=com.test.app','https://play.google.com/store/apps/details','https://user:pass@play.google.com/store/apps/details?id=com.test.app']) {
    const e=evaluate({android,ios:'https://untrusted.example/ios'});
    assert.equal(e['android-link'].hidden,true);
    assert.equal(e['ios-link'].hidden,true);
  }
});
