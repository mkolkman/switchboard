const test = require('node:test');
const assert = require('node:assert/strict');
const { isOpenError } = require('../bugsnag');

test('errors marked fixed or ignored are left out, others stay', () => {
  assert.equal(isOpenError({ status: 'fixed' }), false);
  assert.equal(isOpenError({ status: 'ignored' }), false);
  for (const status of ['open', 'in progress', 'for_review', 'snoozed', '', undefined]) assert.equal(isOpenError({ status }), true);
});
