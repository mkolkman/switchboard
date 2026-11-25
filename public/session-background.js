// What a new session knows before its first message: the plan or the ticket
// it was started from, put in its system prompt instead of being sent as a
// message, so the session waits for the user and reads it when it needs it.
// Codex has no system prompt option: there it becomes the first message.

/** The background of a session started in a plan's project; null for a plan that is no issue. */
function planBackground(ref, name) {
  const m = String(ref || '').match(/^([\w.-]+)\/([\w.-]+)#(\d+)$/);
  if (!m) return null;
  const [, owner, repo, number] = m;
  return [
    `This session belongs to the plan "${name}". Its wayfinder map is GitHub issue ${owner}/${repo}#${number} (https://github.com/${owner}/${repo}/issues/${number}): the plan's tickets, decisions and what comes next.`,
    `Read it before your first answer: \`gh issue view ${number} -R ${owner}/${repo}\`.`,
  ].join('\n');
}

/** The background of a session started on a support ticket. `attachments` is the text saying where its files were saved. */
function ticketBackground(ticket, skill, attachments = '') {
  const app = ticket.app || 'Help Scout';
  const subject = ticket.subject ? ` ("${ticket.subject}")` : '';
  return [
    `This session is about ${app} ticket #${ticket.number}${subject}: ${ticket.url}.`,
    app === 'Help Scout'
      ? 'Read the ticket before your first answer, with the customer-support skill\'s Help Scout tools.'
      : 'Read the ticket before your first answer, with the support-desk MCP tools (get-ticket).',
    `Wait for the user's message. To write a reply to the customer, use ${skill}.`,
  ].join('\n') + (attachments || '');
}

/** Launch options with a background added: after the system prompt for Claude, as the first message for Codex. */
function withBackground(options, text) {
  if (!text) return options;
  if (options.runtime === 'codex') {
    if (!options.initialPrompt) options.initialPrompt = text;
    return options;
  }
  options.appendSystemPrompt = options.appendSystemPrompt ? `${options.appendSystemPrompt}\n\n${text}` : text;
  return options;
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = { planBackground, ticketBackground, withBackground };
}
