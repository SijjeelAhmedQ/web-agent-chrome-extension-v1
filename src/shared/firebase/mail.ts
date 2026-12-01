import { firebaseAuth } from './app';

/**
 * Web Agent's own account e-mails (server/ — Node + Express on Vercel, sent from Gmail, in our design). When it can't
 * be reached, the caller sends Firebase's plain e-mail instead: an e-mail is never just not sent.
 */
export const MAIL_URL = 'https://web-agent-mail.vercel.app';

async function post(path: string, body: unknown, withToken: boolean): Promise<boolean> {
  try {
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    if (withToken) {
      const token = await firebaseAuth().currentUser?.getIdToken();
      if (!token) return false;
      headers.Authorization = `Bearer ${token}`;
    }
    const res = await fetch(`${MAIL_URL}${path}`, { method: 'POST', headers, body: JSON.stringify(body) });
    return res.ok;
  } catch {
    return false;
  }
}

/** “Confirm your e-mail”, to the signed-in user. False: not sent this way. */
export const mailVerification = () => post('/send-verification', {}, true);

/** “Set your password”, to whoever asked (forgot password; an admin for a user). False: not sent this way. */
export const mailReset = (email: string) => post('/send-reset', { email: email.trim() }, false);

/** An admin's new user: both steps in one e-mail. False: not sent this way. */
export const mailInvite = (email: string) => post('/send-invite', { email: email.trim() }, true);
