// What a Web Agent e-mail link asked for: confirm the address, set a new password, or take back an e-mail change.
// Firebase's own handler, in the extension's look. Nothing typed here leaves for anywhere but Firebase.
import { initializeApp } from 'https://www.gstatic.com/firebasejs/13.2.0/firebase-app.js';
import {
  applyActionCode,
  checkActionCode,
  confirmPasswordReset,
  getAuth,
  verifyPasswordResetCode,
} from 'https://www.gstatic.com/firebasejs/13.2.0/firebase-auth.js';

const app = initializeApp({
  apiKey: 'AIzaSyA8XkelX3StioOM9aT5Nqxn7kL-SZAbZdQ',
  authDomain: 'web-agent-extension.firebaseapp.com',
  projectId: 'web-agent-extension',
  appId: '1:857395780027:web:c7de824a27f8ccb1b0cc9e',
});
const auth = getAuth(app);

const params = new URLSearchParams(location.search);
const mode = params.get('mode');
const code = params.get('oobCode');
// The code is in the address: out of it (and out of the history) once read.
history.replaceState(null, '', location.pathname);

const card = document.getElementById('card');
const view = document.getElementById('view');

/** A small element: el('p', { class: 'sub' }, 'text', child…). Text only — never HTML. */
function el(tag, attrs = {}, ...kids) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k === 'class') node.className = v;
    else if (k.startsWith('on')) node.addEventListener(k.slice(2), v);
    else node.setAttribute(k, v);
  }
  for (const kid of kids.flat()) if (kid !== null && kid !== undefined && kid !== false) node.append(kid);
  return node;
}

const ICON = {
  ok: '<svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="M20 6 9 17l-5-5"/></svg>',
  bad: '<svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"/><path d="M12 8v5"/><path d="M12 16.5h.01"/></svg>',
  eye: '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12Z"/><circle cx="12" cy="12" r="3"/></svg>',
  eyeOff: '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M10.7 5.1A10.7 10.7 0 0 1 12 5c6.5 0 10 7 10 7a17.6 17.6 0 0 1-3.2 4.2"/><path d="M6.6 6.6A17.2 17.2 0 0 0 2 12s3.5 7 10 7a9.7 9.7 0 0 0 5.4-1.6"/><path d="M14.1 14.1a3 3 0 0 1-4.2-4.2"/><path d="m2 2 20 20"/></svg>',
};

function badge(kind) {
  const b = el('div', { class: `badge ${kind}`, 'aria-hidden': 'true' });
  b.innerHTML = ICON[kind]; // our own fixed icon, not anything from the link
  return b;
}

function show(...nodes) {
  view.replaceChildren(...nodes);
  card.setAttribute('aria-busy', 'false');
  card.querySelector('.mark').hidden = nodes.some((n) => n.classList?.contains('badge'));
  view.querySelector('input, button')?.focus();
}

function done(title, text, steps) {
  show(
    badge('ok'),
    el('h1', { class: 'title center' }, title),
    el('p', { class: 'sub center' }, text),
    steps ? el('div', { class: 'steps' }, el('ol', {}, steps.map((s) => el('li', {}, s)))) : null,
  );
}

function failed(title, text) {
  show(badge('bad'), el('h1', { class: 'title center' }, title), el('p', { class: 'sub center' }, text));
}

const expired = () =>
  failed('This link no longer works', 'It was used already, or it is too old. Ask for a new one: in Web Agent, click “Forgot password?” — or “Send the e-mail again” to confirm your address.');

const SIGN_IN = [
  el('span', {}, 'Open ', el('b', {}, 'Web Agent'), ' in Chrome (the side panel).'),
  el('span', {}, 'Sign in with your ', el('b', {}, 'username'), ' or ', el('b', {}, 'e-mail'), ' and your password.'),
];

async function verifyEmail() {
  try {
    await applyActionCode(auth, code);
    done('Your e-mail is confirmed', 'You can close this tab and go back to Web Agent.', [
      el('span', {}, 'In the Web Agent panel, click ', el('b', {}, '“I’ve confirmed it”'), ' — or sign in.'),
      el('span', {}, 'Your agents, knowledge and history are with you there.'),
    ]);
  } catch {
    expired();
  }
}

async function resetPassword() {
  let email;
  try {
    email = await verifyPasswordResetCode(auth, code);
  } catch {
    return expired();
  }

  const pass = el('input', { id: 'pass', type: 'password', autocomplete: 'new-password', minlength: '8', required: '' });
  const again = el('input', { id: 'again', type: 'password', autocomplete: 'new-password', required: '' });
  const eye = (input) => {
    const b = el('button', { type: 'button', class: 'eye', 'aria-label': 'Show password', 'aria-pressed': 'false' });
    b.innerHTML = ICON.eye;
    b.addEventListener('click', () => {
      const shown = input.type === 'text';
      input.type = shown ? 'password' : 'text';
      b.innerHTML = shown ? ICON.eye : ICON.eyeOff;
      b.setAttribute('aria-pressed', String(!shown));
      b.setAttribute('aria-label', shown ? 'Show password' : 'Hide password');
    });
    return b;
  };
  const long = el('li', {}, 'At least 8 characters');
  const mixed = el('li', {}, 'A letter and a number');
  const same = el('li', {}, 'Both passwords match');
  const error = el('p', { class: 'error', role: 'alert', hidden: '' });
  const submit = el('button', { class: 'btn', type: 'submit', disabled: '' }, 'Set password');

  const check = () => {
    const p = pass.value;
    const ok = [p.length >= 8, /[a-z]/i.test(p) && /\d/.test(p), !!p && p === again.value];
    [long, mixed, same].forEach((li, i) => li.classList.toggle('met', ok[i]));
    submit.disabled = !ok.every(Boolean);
    return ok.every(Boolean);
  };
  pass.addEventListener('input', check);
  again.addEventListener('input', check);

  const form = el(
    'form',
    {
      novalidate: '',
      onsubmit: async (e) => {
        e.preventDefault();
        if (!check()) return;
        error.hidden = true;
        submit.disabled = true;
        submit.textContent = 'Setting…';
        try {
          await confirmPasswordReset(auth, code, pass.value);
          done('Your password is set', 'Sign in to Web Agent with it now.', SIGN_IN);
        } catch (err) {
          const weak = String(err?.code ?? '').includes('weak-password');
          error.textContent = weak ? 'That password is too weak — make it longer.' : 'It couldn’t be set. The link may have expired — ask for a new one.';
          error.hidden = false;
          submit.textContent = 'Set password';
          check();
        }
      },
    },
    el('label', { for: 'pass' }, 'New password'),
    el('div', { class: 'field' }, pass, eye(pass)),
    el('label', { for: 'again' }, 'Type it again'),
    el('div', { class: 'field' }, again, eye(again)),
    el('ul', { class: 'checks', 'aria-live': 'polite' }, long, mixed, same),
    error,
    submit,
  );
  show(el('h1', { class: 'title' }, 'Set your password'), el('p', { class: 'sub' }, 'For ', el('strong', {}, email), '. Choose one only you know.'), form);
}

async function recoverEmail() {
  try {
    const info = await checkActionCode(auth, code);
    await applyActionCode(auth, code);
    done('Your e-mail is back', `Your account’s e-mail is ${info.data.email ?? 'what it was'} again.`, [
      el('span', {}, 'If you didn’t change it, set a new password: in Web Agent, click ', el('b', {}, '“Forgot password?”'), '.'),
    ]);
  } catch {
    expired();
  }
}

if (!code) failed('Nothing to do here', 'Open this page from the link in a Web Agent e-mail.');
else if (mode === 'verifyEmail') verifyEmail();
else if (mode === 'resetPassword') resetPassword();
else if (mode === 'recoverEmail') recoverEmail();
else failed('This link isn’t one we know', 'Open the newest Web Agent e-mail, or ask for a new link from Web Agent.');
