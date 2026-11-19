// --- Support tab: addresses and waiting times (helpscout-view.js) ---
// To, Cc and Bcc are typed as one line of addresses, a comma between them;
// the suggestions (Support Desk's /addresses) complete the one being typed.
// Pure, so the tests can require them.

/** The addresses in a To, Cc or Bcc line. */
function helpscoutAddressList(line) {
  return String(line || '').split(/[,;\n]/).map(a => a.trim()).filter(Boolean);
}

/** The address being typed: what follows the last comma. */
function helpscoutLastAddressToken(line) {
  const text = String(line || '');
  return text.slice(Math.max(text.lastIndexOf(','), text.lastIndexOf(';')) + 1).trim();
}

/** The line with the address being typed replaced by a picked one, ready for the next. */
function helpscoutReplaceLastAddress(line, address) {
  const text = String(line || '');
  const cut = Math.max(text.lastIndexOf(','), text.lastIndexOf(';')) + 1;
  const head = text.slice(0, cut).trim();
  return `${head ? `${head} ` : ''}${address}, `;
}

/** "2 days", "5 hours", "20 minutes": how long since `iso`, in its largest whole unit (Support Desk's inbox header). */
function helpscoutWaitedFor(iso, now = Date.now()) {
  const minutes = Math.max(0, Math.floor((now - new Date(iso).getTime()) / 60000));
  const unit = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
  if (minutes >= 60 * 24) return unit(Math.floor(minutes / (60 * 24)), 'day');
  if (minutes >= 60) return unit(Math.floor(minutes / 60), 'hour');
  return unit(minutes, 'minute');
}

/** When the longest-waiting ticket that waits for us (Active) last heard from its customer, or null. */
function helpscoutOldestWaiting(conversations) {
  const times = (conversations || []).filter(c => c.status === 'active').map(c => c.waitingSince || c.updatedAt).filter(Boolean);
  return times.length ? times.reduce((a, b) => (new Date(a) <= new Date(b) ? a : b)) : null;
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = { helpscoutAddressList, helpscoutLastAddressToken, helpscoutReplaceLastAddress, helpscoutWaitedFor, helpscoutOldestWaiting };
}
