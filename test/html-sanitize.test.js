const test = require('node:test');
const assert = require('node:assert/strict');
const { isSafeHref, githubImageSrc, isRichEmailHtml } = require('../public/html-sanitize');
const { assetSource, createGithubAssetHandler } = require('../github-assets');

const ID = 'a8ecc46a-e077-46cc-a4d3-39938a16afbe';
const ASSET = `https://github.com/user-attachments/assets/${ID}`;

test('an image attached on GitHub loads through main', () => {
  assert.equal(githubImageSrc(ASSET), `gh-asset://github/${ID}?src=${encodeURIComponent(ASSET)}`);
  const old = `https://github.com/MoveLab-Studio/RP3-App/assets/123/${ID}`;
  assert.equal(githubImageSrc(old), `gh-asset://github/${ID}?src=${encodeURIComponent(old)}`);
});

test('an expired signed image link copied from GitHub still finds the image', () => {
  assert.equal(githubImageSrc(`https://private-user-images.githubusercontent.com/15616251/696483431-${ID}.png?jwt=old`), githubImageSrc(ASSET));
});

test('other images need https', () => {
  assert.equal(githubImageSrc('https://example.com/a.png'), 'https://example.com/a.png');
  assert.equal(githubImageSrc('http://example.com/a.png'), null);
  assert.equal(githubImageSrc('javascript:alert(1)'), null);
});

test('only web, mail and in-page links are followed', () => {
  assert.ok(isSafeHref('https://github.com'));
  assert.ok(isSafeHref('mailto:a@b.c'));
  assert.ok(isSafeHref('#top'));
  assert.ok(!isSafeHref(' javascript:alert(1)'));
  assert.ok(!isSafeHref('data:text/html,x'));
});

test('a formatted email is told apart from typed text', () => {
  assert.ok(isRichEmailHtml('<table><tr><td>x</td></tr></table>'));
  assert.ok(isRichEmailHtml('<p style="color:red">x</p>'));
  assert.ok(isRichEmailHtml('<div><img src="https://x/y.png"></div>'));
  assert.ok(!isRichEmailHtml('<p>Hi,</p><p>Thanks<br>Mike</p>'));
  assert.ok(!isRichEmailHtml(''));
});

test('main only fetches an attachment address, never another host', () => {
  assert.equal(assetSource(githubImageSrc(ASSET)), ASSET);
  assert.equal(assetSource(`gh-asset://github/${ID}?src=${encodeURIComponent('https://evil.example/x')}`), null);
  // The id in the path must be the attachment's own.
  assert.equal(assetSource(`gh-asset://github/00000000-0000-0000-0000-000000000000?src=${encodeURIComponent(ASSET)}`), null);
});

test('main fetches an attachment with the login, keeps images only, and caches them', async () => {
  const calls = [];
  const fetchImpl = async (url, opts) => {
    calls.push([url, opts.headers.Authorization]);
    return new Response(Buffer.from('png'), { headers: { 'Content-Type': 'image/png' } });
  };
  const handle = createGithubAssetHandler(async () => 'tok', { fetchImpl });
  const res = await handle({ url: githubImageSrc(ASSET) });
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('content-type'), 'image/png');
  await handle({ url: githubImageSrc(ASSET) });
  assert.deepEqual(calls, [[ASSET, 'Bearer tok']]);

  const html = createGithubAssetHandler(async () => 'tok', { fetchImpl: async () => new Response('<html>', { headers: { 'Content-Type': 'text/html' } }) });
  assert.equal((await html({ url: githubImageSrc(ASSET) })).status, 415);
  assert.equal((await html({ url: 'gh-asset://github/x?src=https%3A%2F%2Fevil.example' })).status, 400);
});
