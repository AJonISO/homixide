import { api } from '../api.js';
import { html, render, $, formValues, showErrors, busy, toast } from '../ui.js';
import { setUser, go, state } from '../app.js';

const safeNext = (q) => { const n = q.get('next') || ''; return /^\/[a-z]/.test(n) && !n.startsWith('/login') && !n.startsWith('/signup') ? '#' + n : '#/dashboard'; };

export function login({ main, query }) {
  render(main, html`<div class="form-narrow"><div class="card">
    <h1>Log in</h1>
    <form id="f" novalidate>
      <div class="alert error form-error" hidden></div>
      <div class="field"><label for="email">Email</label><input id="email" name="email" type="email" autocomplete="email" required></div>
      <div class="field"><label for="password">Password</label><input id="password" name="password" type="password" autocomplete="current-password" required></div>
      <button class="btn block" type="submit" data-busy-label="Logging in…">Log in</button>
    </form>
    <p class="mt small"><a href="#/forgot-password">Forgot your password?</a></p>
    <p class="small mb0">New to QuizMania? <a href="#/signup${query.get('next') ? '?next=' + encodeURIComponent(query.get('next')) : ''}">Create an account</a></p>
  </div></div>`);
  const f = $('#f', main);
  f.addEventListener('submit', (e) => {
    e.preventDefault();
    busy(f.querySelector('button[type=submit]'), async () => {
      showErrors(f, null);
      try {
        const { user } = await api.post('/auth/login', formValues(f));
        setUser(user);
        go(safeNext(query));
      } catch (err) { showErrors(f, err); }
    });
  });
}

export function signup({ main, query }) {
  render(main, html`<div class="form-narrow"><div class="card">
    <h1>Create your account</h1>
    <form id="f" novalidate>
      <div class="alert error form-error" hidden></div>
      <div class="field"><label for="displayName">Full name</label><input id="displayName" name="displayName" autocomplete="name" maxlength="60" required></div>
      <div class="field"><label for="username">Username</label><input id="username" name="username" autocomplete="username" maxlength="30" required><div class="hint">Letters, digits, dots and underscores. Friends find you by this name.</div></div>
      <div class="field"><label for="email">Email</label><input id="email" name="email" type="email" autocomplete="email" required></div>
      <div class="field"><label for="password">Password</label><input id="password" name="password" type="password" autocomplete="new-password" minlength="8" required><div class="hint">At least 8 characters.</div></div>
      <div class="field"><label for="password2">Confirm password</label><input id="password2" name="password2" type="password" autocomplete="new-password" required></div>
      <button class="btn block" type="submit" data-busy-label="Creating account…">Create account</button>
    </form>
    <p class="mt small mb0">Already have an account? <a href="#/login">Log in</a></p>
  </div></div>`);
  const f = $('#f', main);
  f.addEventListener('submit', (e) => {
    e.preventDefault();
    const v = formValues(f);
    if (v.password !== v.password2) { showErrors(f, { code: 'validation_failed', message: 'Passwords do not match.', details: { password2: 'Passwords do not match.' } }); return; }
    delete v.password2;
    busy(f.querySelector('button[type=submit]'), async () => {
      showErrors(f, null);
      try {
        const { user } = await api.post('/auth/register', v);
        setUser(user);
        toast('Welcome to QuizMania! We sent you an email to confirm your address.', 'success');
        go(safeNext(query));
      } catch (err) { showErrors(f, err); }
    });
  });
}

export function forgot({ main }) {
  render(main, html`<div class="form-narrow"><div class="card">
    <h1>Reset your password</h1>
    <p class="muted">Enter your account email and we will send you a link to choose a new password.</p>
    <form id="f" novalidate>
      <div class="alert error form-error" hidden></div>
      <div class="field"><label for="email">Email</label><input id="email" name="email" type="email" autocomplete="email" required></div>
      <button class="btn block" type="submit">Send reset link</button>
    </form>
    <div id="done"></div>
    <p class="mt small mb0"><a href="#/login">Back to log in</a></p>
  </div></div>`);
  const f = $('#f', main);
  f.addEventListener('submit', (e) => {
    e.preventDefault();
    busy(f.querySelector('button'), async () => {
      showErrors(f, null);
      try { const r = await api.post('/auth/forgot-password', formValues(f)); render($('#done', main), html`<div class="alert success mt">${r.message}</div>`); f.reset(); }
      catch (err) { showErrors(f, err); }
    });
  });
}

export function reset({ main, query }) {
  const token = query.get('token') || '';
  render(main, html`<div class="form-narrow"><div class="card">
    <h1>Choose a new password</h1>
    ${token ? html`<form id="f" novalidate>
      <div class="alert error form-error" hidden></div>
      <div class="field"><label for="password">New password</label><input id="password" name="password" type="password" autocomplete="new-password" minlength="8" required></div>
      <div class="field"><label for="password2">Confirm new password</label><input id="password2" name="password2" type="password" autocomplete="new-password" required></div>
      <button class="btn block" type="submit">Save new password</button>
    </form>` : html`<div class="alert error">This link is incomplete. Request a new one from <a href="#/forgot-password">the reset page</a>.</div>`}
  </div></div>`);
  const f = $('#f', main);
  f?.addEventListener('submit', (e) => {
    e.preventDefault();
    const v = formValues(f);
    if (v.password !== v.password2) { showErrors(f, { code: 'validation_failed', message: 'Passwords do not match.', details: { password2: 'Passwords do not match.' } }); return; }
    busy(f.querySelector('button'), async () => {
      try {
        await api.post('/auth/reset-password', { token, password: v.password });
        setUser(null);
        toast('Your password was changed. Log in with the new password.', 'success');
        go('#/login');
      } catch (err) { showErrors(f, err); }
    });
  });
}

export async function verify({ main, query }) {
  render(main, html`<div class="form-narrow"><div class="card"><h1>Confirming your email…</h1></div></div>`);
  try {
    await api.post('/auth/verify-email', { token: query.get('token') || '' });
    if (state.user) state.user.emailVerified = true;
    render(main, html`<div class="form-narrow"><div class="card"><h1>Email confirmed</h1><p>Thank you. Your email address is confirmed.</p><a class="btn" href="${state.user ? '#/dashboard' : '#/login'}">Continue</a></div></div>`);
  } catch (err) {
    render(main, html`<div class="form-narrow"><div class="card"><h1>Link not valid</h1><div class="alert error">${err.message}</div><p>${state.user ? html`You can request a new link from your <a href="#/profile">profile</a>.` : html`<a href="#/login">Log in</a> to request a new link.`}</p></div></div>`);
  }
}
