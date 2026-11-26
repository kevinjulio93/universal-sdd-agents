const test = require('node:test');
const assert = require('node:assert/strict');
const { getHealth } = require('../src/api');
const { renderBadge } = require('../src/ui');

test('basic node app health and badge render', () => {
  assert.deepEqual(getHealth(), { status: 'ok' });
  assert.equal(renderBadge('ok'), '<span class="badge">ok</span>');
});
