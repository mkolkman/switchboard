// Images attached to PRs and issues (github.com/user-attachments/assets/<id>)
// only load for someone signed in to GitHub, so the app's pages cannot show
// them by their link. The renderer points them at gh-asset://github/<id>?src=
// (html-sanitize.js) and this fetches the image with your GitHub login.
// The login is only ever sent to github.com, for an attachment's own address.

const { GITHUB_ASSET_RE, GITHUB_ASSET_SCHEME } = require('./public/html-sanitize');

const GITHUB_ASSET_SCHEMES = [{
  scheme: GITHUB_ASSET_SCHEME,
  privileges: { standard: true, secure: true },
}];
const MAX_ASSET_BYTES = 25 * 1024 * 1024;
const CACHE_ENTRIES = 60; // recent images, kept so a repaint does not fetch them again

/** The attachment address a gh-asset:// request stands for, or null when it is not one. */
function assetSource(requestUrl) {
  let url;
  try { url = new URL(requestUrl); } catch { return null; }
  const src = url.searchParams.get('src') || '';
  const match = src.match(GITHUB_ASSET_RE);
  if (!match || match[1].toLowerCase() !== url.pathname.slice(1).toLowerCase()) return null;
  return src;
}

/** A handler for protocol.handle: fetch with `getToken()` (GitHub login), images only, cached. */
function createGithubAssetHandler(getToken, { fetchImpl = fetch } = {}) {
  const cache = new Map(); // src → { body, type }
  return async function handleGithubAsset(request) {
    const src = assetSource(request.url);
    if (!src) return new Response('Not a GitHub attachment', { status: 400 });
    const hit = cache.get(src);
    if (hit) {
      cache.delete(src);
      cache.set(src, hit);
      return new Response(hit.body, { headers: { 'Content-Type': hit.type } });
    }
    try {
      // fetch drops the Authorization header when GitHub redirects to its file store.
      const res = await fetchImpl(src, { headers: { Authorization: `Bearer ${await getToken()}`, 'User-Agent': 'Switchboard' } });
      const type = res.headers.get('content-type') || '';
      if (!res.ok) return new Response(`GitHub answered ${res.status}`, { status: res.status });
      if (!/^(image|video)\//i.test(type)) return new Response('Not an image', { status: 415 });
      const body = Buffer.from(await res.arrayBuffer());
      if (body.length > MAX_ASSET_BYTES) return new Response('Too big', { status: 413 });
      cache.set(src, { body, type });
      if (cache.size > CACHE_ENTRIES) cache.delete(cache.keys().next().value);
      return new Response(body, { headers: { 'Content-Type': type } });
    } catch (err) {
      return new Response(String(err?.message || err), { status: 502 });
    }
  };
}

module.exports = { GITHUB_ASSET_SCHEME, GITHUB_ASSET_SCHEMES, assetSource, createGithubAssetHandler };
