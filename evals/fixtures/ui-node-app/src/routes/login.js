function renderLoginPage(errorMessage = '') {
  const errHtml = errorMessage ? `<p role="alert">${String(errorMessage)}</p>` : '';
  return `<main><form data-testid="login-form"><input name="email" />${errHtml}<button type="submit">Sign in</button></form></main>`;
}

module.exports = { renderLoginPage };
