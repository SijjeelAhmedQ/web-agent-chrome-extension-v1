import { Button, Input } from 'antd';
import { Bot, MailCheck } from 'lucide-react';
import { useEffect, useState, type FormEvent, type ReactNode } from 'react';
import { startSync, type SyncStatus } from '@/shared/firebase/sync';
import { isAdmin, myProfile, touchProfile, watchDisabled } from '@/shared/firebase/profiles';
import { AccountContext } from '../hooks/useAccount';
import { authMessage, freshToken, refreshAccount, resendVerification, resetPassword, signOutNow, watchAccount, type Account } from '@/shared/firebase/app';
import { emailFor, signIn, signUp, validUsername } from '@/shared/firebase/usernames';

/**
 * Nothing of the extension without an account: the sign-in (or sign-up) screen until the user is signed in with a
 * verified e-mail, then the page itself.
 */
export function AuthGate({ children }: { children: ReactNode }) {
  const [account, setAccount] = useState<Account | null | undefined>(undefined);
  const [admin, setAdmin] = useState(false);
  const [off, setOff] = useState(false);
  const [sync, setSync] = useState<SyncStatus>({ state: 'idle' });
  /** Has a profile — an admin added this account (undefined: still looking). */
  const [member, setMember] = useState<boolean | undefined>(undefined);
  useEffect(() => watchAccount(setAccount), []);
  // Signed in with a verified e-mail: the profile kept, whether an admin switched the user off watched, and the setup
  // and knowledge kept the same as the account's cloud copy.
  const uid = account?.emailVerified ? account.uid : null;
  useEffect(() => {
    if (!uid || !account) return;
    let stop: (() => void) | null = null;
    let gone = false;
    const unwatchOff = watchDisabled(uid, (o) => !gone && setOff(o));
    // Only an account an admin added (it has a profile) gets in — and only then is anything synced.
    void freshToken()
      .then(() => touchProfile(account).catch(() => undefined))
      .then(() => myProfile(uid))
      .then((p) => {
        if (gone) return;
        setMember(!!p);
        if (!p) return;
        void isAdmin(uid).then((a) => !gone && setAdmin(a));
        void startSync(uid, (s) => {
          if (gone) return;
          setSync(s);
          if (s.state === 'error') console.warn('[sync]', s.error);
        }).then((f) => (gone ? f() : (stop = f)));
      })
      .catch(() => !gone && setMember(false));
    return () => {
      gone = true;
      stop?.();
      unwatchOff();
      setAdmin(false);
      setOff(false);
      setMember(undefined);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once per signed-in user
  }, [uid]);
  if (account === undefined) return <div className="auth-wait" aria-busy="true" />;
  if (!account) return <SignIn />;
  if (!account.emailVerified) return <Verify account={account} onVerified={setAccount} />;
  if (member === undefined) return <div className="auth-wait" aria-busy="true" />;
  if (!member) return <NoAccess email={account.email ?? ''} />;
  if (off) return <SwitchedOff email={account.email ?? ''} />;
  return <AccountContext.Provider value={{ account, admin, sync }}>{children}</AccountContext.Provider>;
}

/** Signed in, but no admin added this account: nothing of the extension, and the rules give it no data. */
function NoAccess({ email }: { email: string }) {
  return (
    <Shell title="No access yet" sub={`${email} isn’t on Web Agent. Ask your admin to add you, then sign in again.`}>
      <Button size="large" block onClick={() => void signOutNow()}>
        Sign out
      </Button>
    </Shell>
  );
}

/** An admin switched this user off: nothing of the extension, and the rules give them no data. */
function SwitchedOff({ email }: { email: string }) {
  return (
    <Shell title="Your account is switched off" sub={`An admin switched off ${email}. Ask them to switch it on again.`}>
      <Button size="large" block onClick={() => void signOutNow()}>
        Sign out
      </Button>
    </Shell>
  );
}

function Shell({ title, sub, children }: { title: string; sub: string; children: ReactNode }) {
  return (
    <main className="auth">
      <section className="auth-card" aria-labelledby="auth-title">
        <div className="auth-mark" aria-hidden>
          <Bot size={22} />
        </div>
        <h1 id="auth-title" className="auth-title">
          {title}
        </h1>
        <p className="auth-sub">{sub}</p>
        {children}
      </section>
    </main>
  );
}

function SignIn() {
  // Signing in only — an admin makes the accounts (the sign-up form is kept for when that changes).
  const [mode] = useState<'in' | 'up'>('in');
  // Signing in: a username or an e-mail. Signing up: the e-mail, and a username of one's own.
  const [email, setEmail] = useState('');
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [note, setNote] = useState('');

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setError('');
    setNote('');
    if (mode === 'up' && !validUsername(username)) return setError('A username is 3–30 letters, numbers, dots, dashes or underscores.');
    if (mode === 'up' && password.length < 8) return setError('Use a password of at least 8 characters.');
    setBusy(true);
    try {
      await (mode === 'in' ? signIn(email, password) : signUp(email, username, password));
    } catch (err) {
      setError(authMessage(err));
    } finally {
      setBusy(false);
    }
  };

  const forgot = async () => {
    setError('');
    setNote('');
    if (!email.trim()) return setError('Enter your username or e-mail first, then click “Forgot password?”.');
    try {
      const address = await emailFor(email).catch(() => '');
      if (address) await resetPassword(address);
      // The same words whether or not there is such an account: no one learns who has one.
      setNote('If that account exists, an e-mail to set a new password is on its way.');
    } catch (err) {
      setError(authMessage(err));
    }
  };

  return (
    <Shell title={mode === 'in' ? 'Sign in to Web Agent' : 'Create your account'} sub={mode === 'in' ? 'Your agents, knowledge and history are kept with your account.' : 'You’ll get an e-mail to confirm it’s yours.'}>
      <form className="auth-form" onSubmit={submit} noValidate>
        <label className="auth-label" htmlFor="auth-email">
          {mode === 'in' ? 'Username or e-mail' : 'E-mail'}
        </label>
        <Input
          id="auth-email"
          type={mode === 'in' ? 'text' : 'email'}
          autoComplete={mode === 'in' ? 'username' : 'email'}
          value={email}
          onChange={(e) => setEmail(e.target.value)}
          placeholder={mode === 'in' ? 'yourname or you@example.com' : 'you@example.com'}
          size="large"
          autoFocus
        />
        {mode === 'up' && (
          <>
            <label className="auth-label" htmlFor="auth-username">
              Username
            </label>
            <Input id="auth-username" autoComplete="username" value={username} onChange={(e) => setUsername(e.target.value)} placeholder="3–30 letters or numbers" size="large" />
          </>
        )}
        <label className="auth-label" htmlFor="auth-password">
          Password
        </label>
        <Input.Password
          id="auth-password"
          autoComplete={mode === 'in' ? 'current-password' : 'new-password'}
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          placeholder={mode === 'up' ? 'At least 8 characters' : ''}
          size="large"
        />
        {error && (
          <p className="auth-error" role="alert">
            {error}
          </p>
        )}
        {note && (
          <p className="auth-note" role="status">
            {note}
          </p>
        )}
        <Button type="primary" htmlType="submit" size="large" block loading={busy} disabled={!email.trim() || !password || (mode === 'up' && !username.trim())}>
          {mode === 'in' ? 'Sign in' : 'Create account'}
        </Button>
      </form>
      <div className="auth-links">
        {mode === 'in' && (
          <button type="button" className="auth-link" onClick={() => void forgot()}>
            Forgot password?
          </button>
        )}
        {/* No signing up here: an admin adds each user (Users → Add user). */}
        <span className="auth-hint">Accounts are made by your admin.</span>
      </div>
    </Shell>
  );
}

function Verify({ account, onVerified }: { account: Account; onVerified: (a: Account | null) => void }) {
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState('');
  const check = async () => {
    setBusy(true);
    setMsg('');
    try {
      const now = await refreshAccount();
      if (now?.emailVerified) onVerified(now);
      else setMsg('Not confirmed yet — click the link in the e-mail, then try again.');
    } catch (err) {
      setMsg(authMessage(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Shell title="Confirm your e-mail" sub={`We sent a link to ${account.email ?? 'your e-mail'}. Click it, then come back here.`}>
      <div className="auth-verify" aria-hidden>
        <MailCheck size={28} />
      </div>
      {msg && (
        <p className="auth-note" role="status">
          {msg}
        </p>
      )}
      <Button type="primary" size="large" block loading={busy} onClick={() => void check()}>
        I’ve confirmed it
      </Button>
      <div className="auth-links">
        <button
          type="button"
          className="auth-link"
          onClick={() =>
            void resendVerification()
              .then(() => setMsg('Sent again — check your inbox (and spam).'))
              .catch((err) => setMsg(authMessage(err)))
          }
        >
          Send the e-mail again
        </button>
        <button type="button" className="auth-link" onClick={() => void signOutNow()}>
          Use another account
        </button>
      </div>
    </Shell>
  );
}
