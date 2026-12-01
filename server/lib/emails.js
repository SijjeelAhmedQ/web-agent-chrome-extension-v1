// The e-mails Web Agent sends: one look for all — the extension's black-and-white card, its mark, one clear button.
// Tables and inline styles only: what every mail app (Gmail, Outlook, phones) shows the same.

const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

const FONT = "Inter,'Segoe UI',Helvetica,Arial,sans-serif";

function button(href, label) {
  return `<table role="presentation" cellpadding="0" cellspacing="0" style="margin:6px 0;"><tr><td style="background:#0d0d0d;border-radius:999px;">
<a href="${esc(href)}" style="display:inline-block;padding:13px 28px;font-family:${FONT};font-size:15px;font-weight:600;color:#ffffff;text-decoration:none;">${esc(label)}</a>
</td></tr></table>`;
}

/** The card every e-mail sits in. `body` is trusted HTML made here; everything from outside goes through esc(). */
function layout({ preheader, title, body, links }) {
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="color-scheme" content="light"><title>${esc(title)}</title></head>
<body style="margin:0;padding:0;background:#f4f4f5;">
<div style="display:none;max-height:0;overflow:hidden;opacity:0;">${esc(preheader)}</div>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f4f4f5;padding:32px 12px;font-family:${FONT};">
<tr><td align="center">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:480px;background:#ffffff;border:1px solid #e4e4e7;border-radius:16px;">
<tr><td style="padding:30px 32px 6px;">
<table role="presentation" cellpadding="0" cellspacing="0"><tr>
<td style="width:40px;height:40px;background:#0d0d0d;border-radius:12px;text-align:center;vertical-align:middle;color:#ffffff;font-size:20px;line-height:40px;">&#10022;</td>
<td style="padding-left:12px;font-family:${FONT};font-size:16px;font-weight:700;color:#0d0d0d;">Web Agent</td>
</tr></table>
</td></tr>
<tr><td style="padding:22px 32px 8px;font-family:${FONT};">
<h1 style="margin:0 0 10px;font-size:22px;line-height:1.3;font-weight:700;color:#0d0d0d;">${esc(title)}</h1>
${body}
</td></tr>
<tr><td style="padding:18px 32px 28px;font-family:${FONT};">
<p style="margin:0;padding-top:16px;border-top:1px solid #f0f0f0;font-size:12px;line-height:1.6;color:#a1a1aa;">Didn’t expect this e-mail? You can ignore it — nothing changes.<br>
Button not working? Copy ${links.length > 1 ? 'these' : 'this'} into your browser:<br>
${links.map((l) => `<span style="color:#71717a;word-break:break-all;">${esc(l)}</span>`).join('<br>')}</p>
</td></tr>
</table>
<p style="margin:16px 0 0;font-size:12px;color:#a1a1aa;font-family:${FONT};">Web Agent · the browser agent that works websites for you</p>
</td></tr>
</table>
</body></html>`;
}

const p = (html) => `<p style="margin:0 0 14px;font-size:15px;line-height:1.6;color:#52525b;">${html}</p>`;
const small = (html) => `<p style="margin:14px 0 0;font-size:13px;line-height:1.6;color:#71717a;">${html}</p>`;

export function verifyEmail({ email, link }) {
  return {
    subject: 'Confirm your e-mail for Web Agent',
    html: layout({
      preheader: 'One click to confirm your address.',
      title: 'Confirm your e-mail',
      body: p(`Click the button to confirm <strong style="color:#18181b;">${esc(email)}</strong> is yours.`) + button(link, 'Confirm e-mail') + small('Then go back to the Web Agent panel and click <strong style="color:#3f3f46;">“I’ve confirmed it”</strong>.'),
      links: [link],
    }),
    text: `Confirm your e-mail for Web Agent (${email}): ${link}`,
  };
}

export function resetPassword({ email, link }) {
  return {
    subject: 'Set your Web Agent password',
    html: layout({
      preheader: 'Choose a new password for your Web Agent account.',
      title: 'Set your password',
      body: p(`Click the button to choose a password for <strong style="color:#18181b;">${esc(email)}</strong>.`) + button(link, 'Set password') + small('Then sign in to Web Agent with your <strong style="color:#3f3f46;">username</strong> or e-mail. The link works once, for a short time.'),
      links: [link],
    }),
    text: `Set your Web Agent password (${email}): ${link}`,
  };
}

export function invite({ email, name, username, role, verifyLink, resetLink }) {
  const hi = name ? `Hello ${esc(name)},` : 'Hello,';
  return {
    subject: 'You’re invited to Web Agent',
    html: layout({
      preheader: 'Your Web Agent account is ready — two steps to start.',
      title: 'Your Web Agent account is ready',
      body:
        p(`${hi}<br>An admin added you to Web Agent as <strong style="color:#18181b;">${role === 'admin' ? 'an admin' : 'a controller'}</strong>. Your username is <strong style="color:#18181b;">${esc(username)}</strong>.`) +
        p('<strong style="color:#18181b;">1.</strong> Confirm this is your e-mail:') +
        button(verifyLink, 'Confirm e-mail') +
        p('<strong style="color:#18181b;">2.</strong> Choose your password:') +
        button(resetLink, 'Set password') +
        small(`Then open Web Agent in Chrome and sign in with <strong style="color:#3f3f46;">${esc(username)}</strong> (or ${esc(email)}) and your password.`),
      links: [verifyLink, resetLink],
    }),
    text: `You're invited to Web Agent as ${role}. Username: ${username}.\n1. Confirm your e-mail: ${verifyLink}\n2. Set your password: ${resetLink}`,
  };
}
