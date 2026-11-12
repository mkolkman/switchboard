// --- HTML from elsewhere, made safe to show ---
// PR descriptions and comments may hold HTML (<img>, <details>, <sub>), and
// Help Scout threads are whole emails. Both are cleaned here before they are
// drawn: GitHub's markdown keeps an allowlist of tags and attributes and is
// drawn in the app; an email keeps its own look in a sandboxed frame with no
// scripts (helpscoutEmailFrame).
// The URL rules are pure and required by the tests; the DOM walks run in the
// renderer only.

const GITHUB_ASSET_RE = /^https:\/\/github\.com\/(?:user-attachments\/assets|[\w.-]+\/[\w.-]+\/assets\/\d+)\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\b/i;

const GITHUB_SIGNED_IMAGE_RE = /^https:\/\/private-user-images\.githubusercontent\.com\/\d+\/\d+-([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.\w+(?:\?|$)/i;

/** A link that may be followed: web, mail, or a place on the page. */
function isSafeHref(url) {
  return /^(https?:|mailto:|#)/i.test(String(url || '').trim());
}

// Images attached on GitHub are served from main (github-assets.js), which
// adds your GitHub login: a page outside github.com cannot load them.
const GITHUB_ASSET_SCHEME = 'gh-asset';

/** The address to load an image in a PR from, or null to leave it out: attached ones through main, others over https only. */
function githubImageSrc(src) {
  let url = String(src || '').trim();
  // A signed link copied from GitHub expires within minutes; its asset id still finds the image.
  const signed = url.match(GITHUB_SIGNED_IMAGE_RE);
  if (signed) url = `https://github.com/user-attachments/assets/${signed[1]}`;
  const asset = url.match(GITHUB_ASSET_RE);
  if (asset) return `${GITHUB_ASSET_SCHEME}://github/${asset[1].toLowerCase()}?src=${encodeURIComponent(url)}`;
  return /^https:\/\//i.test(url) ? url : null;
}

/** Whether a Help Scout body is a formatted email (drawn as one) rather than typed text. */
function isRichEmailHtml(html) {
  return /<(img|table|style|font|center)\b|\sstyle\s*=|\sbgcolor\s*=/i.test(String(html || ''));
}

const GITHUB_HTML_TAGS = new Set([
  'p', 'br', 'hr', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'strong', 'b', 'em', 'i', 'u', 's', 'del', 'ins', 'sub', 'sup',
  'code', 'pre', 'blockquote', 'ul', 'ol', 'li', 'a', 'img', 'table', 'thead', 'tbody', 'tfoot', 'tr', 'th', 'td',
  'details', 'summary', 'div', 'span', 'kbd', 'input', 'picture',
]);
const GITHUB_HTML_ATTRS = {
  a: ['href', 'title'], img: ['src', 'alt', 'title', 'width', 'height'], ol: ['start'], th: ['align', 'colspan', 'rowspan'],
  td: ['align', 'colspan', 'rowspan'], p: ['align'], div: ['align'], h1: ['align'], h2: ['align'], h3: ['align'],
  details: ['open'], input: ['type', 'checked', 'disabled'], code: ['class'],
};
// Gone with everything in them; other unknown tags give way to their content.
const DROPPED_TAGS = new Set(['script', 'style', 'iframe', 'frame', 'object', 'embed', 'form', 'textarea', 'select', 'button', 'link', 'meta', 'base', 'svg', 'math', 'template', 'noscript', 'audio', 'video', 'source']);

/**
 * GitHub markdown already turned into HTML, with only the allowed tags and
 * attributes left. Images load from https only, attached ones through main;
 * links open outside the app.
 */
function sanitizeGithubHtml(html) {
  const doc = new DOMParser().parseFromString(`<body>${html}</body>`, 'text/html');
  const clean = (node) => {
    for (const el of [...node.children]) {
      const tag = el.tagName.toLowerCase();
      if (DROPPED_TAGS.has(tag) || (tag === 'input' && el.getAttribute('type') !== 'checkbox')) { el.remove(); continue; }
      clean(el);
      if (!GITHUB_HTML_TAGS.has(tag)) { el.replaceWith(...el.childNodes); continue; }
      const allowed = GITHUB_HTML_ATTRS[tag] || [];
      for (const { name } of [...el.attributes]) if (!allowed.includes(name)) el.removeAttribute(name);
      if (tag === 'a') {
        if (!isSafeHref(el.getAttribute('href'))) el.removeAttribute('href');
        else if (!el.getAttribute('href').startsWith('#')) el.setAttribute('target', '_blank');
      } else if (tag === 'img') {
        const src = githubImageSrc(el.getAttribute('src'));
        if (!src) { el.replaceWith(doc.createTextNode(el.getAttribute('alt') || '')); continue; }
        el.setAttribute('src', src);
        el.setAttribute('loading', 'lazy');
      } else if (tag === 'input') {
        el.setAttribute('disabled', '');
      } else if (tag === 'code' && !/^language-[\w-]+$/.test(el.getAttribute('class') || '')) {
        el.removeAttribute('class');
      }
    }
  };
  clean(doc.body);
  return doc.body.innerHTML;
}

/**
 * An email's HTML for a sandboxed frame: its look kept, everything that runs
 * or reaches out removed (the frame's sandbox and policy stop the rest), and
 * links opening in the browser.
 */
function sanitizeEmailHtml(html) {
  const doc = new DOMParser().parseFromString(String(html || ''), 'text/html');
  doc.querySelectorAll('script, iframe, frame, object, embed, form, link, meta, base, template, noscript').forEach(el => el.remove());
  for (const el of doc.querySelectorAll('*')) {
    for (const { name, value } of [...el.attributes]) {
      if (/^on/i.test(name) || ((name === 'href' || name === 'src' || name === 'action' || name === 'xlink:href') && !/^(https?:|mailto:|data:image\/|cid:|#)/i.test(value.trim()))) el.removeAttribute(name);
    }
  }
  doc.querySelectorAll('img[src^="cid:"]').forEach(el => el.remove());
  doc.querySelectorAll('a[href]').forEach(a => a.setAttribute('target', '_blank'));
  return doc.body.innerHTML;
}

/** A whole page for an email frame: the cleaned email on a light page, nothing allowed to run. */
function emailFrameDocument(html) {
  const policy = "default-src 'none'; img-src https: data:; style-src 'unsafe-inline'; font-src https: data:";
  return `<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${policy}"><base target="_blank">`
    + '<style>html{background:#fff;color:#1d1d22}body{margin:12px 14px;font:13px/1.5 -apple-system,BlinkMacSystemFont,sans-serif;overflow-wrap:anywhere}img{max-width:100%;height:auto}table{max-width:100%}</style>'
    + `</head><body>${sanitizeEmailHtml(html)}</body></html>`;
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = { isSafeHref, githubImageSrc, isRichEmailHtml, GITHUB_ASSET_RE, GITHUB_ASSET_SCHEME };
}
