// Web Agent's mail server: the account e-mails (confirm, set password, invite) in our own design, sent from Gmail.
// Firebase makes the links (firebase-admin); nothing here keeps a password or a patient's data.
//
// Secrets, set in Vercel (never in the repo):
//   FIREBASE_SERVICE_ACCOUNT  the service account JSON (one line)
//   GMAIL_USER                the address it sends from
//   GMAIL_APP_PASSWORD        that Gmail's 16-letter app password
// Optional: ACTION_URL (the page the links open), ALLOWED_ORIGINS (comma-separated; the extension's origin).
import { createHash } from 'node:crypto';
import cors from 'cors';
import express from 'express';
import { cert, getApps, initializeApp } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import { FieldValue, getFirestore } from 'firebase-admin/firestore';
import nodemailer from 'nodemailer';
import { invite, resetPassword, verifyEmail } from '../lib/emails.js';

const ACTION_URL = process.env.ACTION_URL || 'https://web-agent-extension.web.app/auth/action';
const ORIGINS = (process.env.ALLOWED_ORIGINS || 'chrome-extension://eekgaldgcdefcfccijdingiabiinhpib').split(',').map((s) => s.trim()).filter(Boolean);

function firebase() {
  if (!getApps().length) initializeApp({ credential: cert(JSON.parse(process.env.FIREBASE_SERVICE_ACCOUNT || '{}')) });
  return { auth: getAuth(), db: getFirestore() };
}

let mailer = null;
const mail = () =>
  (mailer ??= nodemailer.createTransport({ service: 'gmail', auth: { user: process.env.GMAIL_USER, pass: process.env.GMAIL_APP_PASSWORD } }));

async function send(to, { subject, html, text }) {
  await mail().sendMail({ from: { name: 'Web Agent', address: process.env.GMAIL_USER }, to, subject, html, text });
}

/** Firebase's link, opening our page instead of Firebase's: only its mode and code are kept. */
function ourLink(firebaseLink) {
  const u = new URL(firebaseLink);
  const mode = u.searchParams.get('mode');
  const code = u.searchParams.get('oobCode');
  return `${ACTION_URL}?mode=${encodeURIComponent(mode)}&oobCode=${encodeURIComponent(code)}`;
}

/** At most `max` sends per `minutes` for this key (an e-mail, an address on the net) — kept in Firestore. */
async function allowed(key, max, minutes) {
  const { db } = firebase();
  const ref = db.collection('mailLimits').doc(createHash('sha256').update(key).digest('hex'));
  return db.runTransaction(async (t) => {
    const snap = await t.get(ref);
    const now = Date.now();
    const d = snap.exists ? snap.data() : null;
    if (!d || now - d.since > minutes * 60_000) {
      t.set(ref, { since: now, count: 1 });
      return true;
    }
    if (d.count >= max) return false;
    t.update(ref, { count: FieldValue.increment(1) });
    return true;
  });
}

/** The signed-in Firebase user who called (their ID token), or null. */
async function caller(req) {
  const token = (req.get('authorization') || '').replace(/^Bearer\s+/i, '');
  if (!token) return null;
  try {
    return await firebase().auth.verifyIdToken(token);
  } catch {
    return null;
  }
}

const ip = (req) => (req.get('x-forwarded-for') || req.ip || '').split(',')[0].trim();
const validEmail = (s) => typeof s === 'string' && s.length <= 254 && /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(s.trim());

const app = express();
app.disable('x-powered-by');
app.use(cors({ origin: (origin, cb) => cb(null, !origin || ORIGINS.includes(origin)), methods: ['POST'], allowedHeaders: ['Content-Type', 'Authorization'] }));
app.use(express.json({ limit: '4kb' }));

app.get('/', (_req, res) => res.json({ ok: true, service: 'web-agent-mail' }));

// The signed-in user's own address, to confirm it.
app.post('/send-verification', async (req, res) => {
  const me = await caller(req);
  if (!me?.email) return res.status(401).json({ error: 'sign in first' });
  if (me.email_verified) return res.json({ ok: true, already: true });
  if (!(await allowed(`verify:${me.uid}`, 5, 60))) return res.status(429).json({ error: 'too many — try again in an hour' });
  try {
    const link = ourLink(await firebase().auth.generateEmailVerificationLink(me.email));
    await send(me.email, verifyEmail({ email: me.email, link }));
    res.json({ ok: true });
  } catch (err) {
    console.error('verify', err?.code || err?.message);
    res.status(500).json({ error: 'could not send' });
  }
});

// Forgot password: anyone may ask, and hears the same whether or not the address has an account.
app.post('/send-reset', async (req, res) => {
  const email = String(req.body?.email || '').trim().toLowerCase();
  if (!validEmail(email)) return res.status(400).json({ error: 'not an e-mail address' });
  if (!(await allowed(`reset:${email}`, 5, 60)) || !(await allowed(`reset-ip:${ip(req)}`, 20, 60))) return res.status(429).json({ error: 'too many — try again in an hour' });
  try {
    const link = ourLink(await firebase().auth.generatePasswordResetLink(email));
    await send(email, resetPassword({ email, link }));
  } catch (err) {
    // No such account (or it couldn't be made): said the same as success — no one learns who has an account.
    if (err?.code !== 'auth/user-not-found' && err?.code !== 'auth/email-not-found') console.error('reset', err?.code || err?.message);
  }
  res.json({ ok: true });
});

// An admin's new user: one e-mail with both steps — confirm the address, choose a password.
app.post('/send-invite', async (req, res) => {
  const me = await caller(req);
  if (!me) return res.status(401).json({ error: 'sign in first' });
  const { auth, db } = firebase();
  const isAdmin = (await db.collection('admins').doc(me.uid).get()).exists;
  if (!isAdmin || !me.email_verified) return res.status(403).json({ error: 'admins only' });
  const email = String(req.body?.email || '').trim().toLowerCase();
  if (!validEmail(email)) return res.status(400).json({ error: 'not an e-mail address' });
  if (!(await allowed(`invite:${email}`, 5, 60))) return res.status(429).json({ error: 'too many — try again in an hour' });
  try {
    const user = await auth.getUserByEmail(email);
    const profile = (await db.collection('profiles').doc(user.uid).get()).data() || {};
    const role = (await db.collection('admins').doc(user.uid).get()).exists ? 'admin' : 'controller';
    const verifyLink = ourLink(await auth.generateEmailVerificationLink(email));
    const resetLink = ourLink(await auth.generatePasswordResetLink(email));
    const name = [profile.firstName, profile.lastName].filter(Boolean).join(' ');
    await send(email, invite({ email, name, username: profile.username || email, role, verifyLink, resetLink }));
    res.json({ ok: true });
  } catch (err) {
    console.error('invite', err?.code || err?.message);
    res.status(500).json({ error: 'could not send' });
  }
});

export default app;
