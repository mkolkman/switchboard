// kbd-hints.js: keyboard shortcuts shown the way macOS shows them.
//
// A shortcut is written as a combo: 'mod+shift+k', 'j', 'esc', 'alt+up'
// (mod is ⌘). kbdLabel turns it into the Mac glyphs (⇧⌘K), kbdHtml into a
// <kbd> badge, and kbdTitle into a tooltip ("Next file  J").
//
// Any element with data-kbd="<combo>" gets its badge revealed while ⌘ is
// held down for a moment, as many Mac apps do, without taking room the rest
// of the time. Loaded by the renderer as a classic script and required by the
// tests, like github-my-review.js.

(function (root) {
  // The order macOS writes modifiers in: ⌃ ⌥ ⇧ ⌘.
  const MODS = [['ctrl', '⌃'], ['alt', '⌥'], ['shift', '⇧'], ['mod', '⌘']];
  const KEYS = {
    esc: '⎋', escape: '⎋', enter: '↵', return: '↵', tab: '⇥', space: 'Space', backspace: '⌫', delete: '⌦',
    slash: '/', up: '↑', down: '↓', left: '←', right: '→', pageup: '⇞', pagedown: '⇟', home: '↖', end: '↘',
  };
  const ALIASES = { cmd: 'mod', meta: 'mod', option: 'alt', opt: 'alt', control: 'ctrl' };

  // Elsewhere than a Mac: words, as Windows and Linux write them (Ctrl+Shift+K).
  const isMac = typeof navigator === 'undefined' || /Mac/i.test(navigator.platform || navigator.userAgent || '');
  const WORDS = { ctrl: 'Ctrl', alt: 'Alt', shift: 'Shift', mod: 'Ctrl' };
  const WORD_KEYS = { esc: 'Esc', escape: 'Esc', enter: 'Enter', return: 'Enter' };

  /** 'mod+shift+k' → '⇧⌘K'; several combos with ' / ' between them ('j / k'). */
  function kbdLabel(combo, mac = isMac) {
    if (!mac) {
      return String(combo || '').split(/\s*\/\s*/).filter(Boolean).map((one) => one.split('+').map((p) => {
        const k = ALIASES[p.trim().toLowerCase()] || p.trim().toLowerCase();
        return WORDS[k] || WORD_KEYS[k] || KEYS[k] || (k.length === 1 ? k.toUpperCase() : k.charAt(0).toUpperCase() + k.slice(1));
      }).join('+')).join(' / ');
    }
    return String(combo || '').split(/\s*\/\s*/).filter(Boolean).map((one) => {
      const parts = one.toLowerCase().split('+').map(p => ALIASES[p.trim()] || p.trim());
      const key = parts.filter(p => !MODS.some(([m]) => m === p)).pop() || '';
      const mods = MODS.filter(([m]) => parts.includes(m)).map(([, g]) => g).join('');
      const keyText = KEYS[key] || (key.length === 1 ? key.toUpperCase() : key.charAt(0).toUpperCase() + key.slice(1));
      return mods + keyText;
    }).join(' / ');
  }

  /** A <kbd> badge for a combo. */
  function kbdHtml(combo, extraClass = '') {
    return `<kbd class="kbd${extraClass ? ` ${extraClass}` : ''}">${kbdLabel(combo).replace(/&/g, '&amp;').replace(/</g, '&lt;')}</kbd>`;
  }

  /** A tooltip with its shortcut after it, as a Mac menu writes it. */
  function kbdTitle(text, combo) {
    return combo ? `${text}  ${kbdLabel(combo)}` : text;
  }

  /** The attributes for an element whose shortcut is revealed while ⌘ is held. */
  function kbdAttrs(combo) {
    const label = kbdLabel(combo).replace(/&/g, '&amp;').replace(/"/g, '&quot;');
    return `data-kbd="${label}"`;
  }

  const api = { kbdLabel, kbdHtml, kbdTitle, kbdAttrs };
  if (typeof module !== 'undefined' && module.exports) { module.exports = api; return; }
  Object.assign(root, api);

  // Hold ⌘ for a moment: every [data-kbd] shows its badge until ⌘ is let go
  // or another key is pressed with it (then it was a shortcut, not a look).
  const REVEAL_AFTER_MS = 450;
  let timer = null;
  const hide = () => { clearTimeout(timer); timer = null; document.body?.classList.remove('kbd-reveal'); };
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Meta' && !e.repeat && !e.shiftKey && !e.altKey && !e.ctrlKey) {
      clearTimeout(timer);
      timer = setTimeout(() => document.body?.classList.add('kbd-reveal'), REVEAL_AFTER_MS);
    } else if (e.key !== 'Meta') hide();
  }, true);
  document.addEventListener('keyup', (e) => { if (e.key === 'Meta') hide(); }, true);
  window.addEventListener('blur', hide);
  document.addEventListener('mousedown', hide, true);
})(typeof window !== 'undefined' ? window : globalThis);
