const test = require('node:test');
const assert = require('node:assert/strict');
const { renderLoginPage } = require('../src/routes/login');

test('login page renders login form', () => {
  const html = renderLoginPage();
  assert.match(html, /data-testid="login-form"/);
});
