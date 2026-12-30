// lib/consultantEmails.ts
//
// Who each consultant report is emailed to, and the email wording.
//
// HOW TO ADD REAL ADDRESSES
// Put the consultant's name exactly as it appears in the "Download Excel" list
// (for example "GWU", "FNA", "J FARRON") on the left, and their address on the
// right. Capitals and spaces in the name don't matter. Separate several
// addresses for one consultant with a comma.
//
// Any consultant NOT listed here goes to PLACEHOLDER_EMAIL, so nothing reaches
// a real consultant until their address is added on purpose.

export const PLACEHOLDER_EMAIL = 'testdev@gigworkersuniverse.com';

export const CONSULTANT_EMAILS: Record<string, string> = {
  // 'GWU': 'someone@example.com',
  // 'FNA': 'fna-lead@example.com, fna-team@example.com',
};

/** Sender, and the address CC'd on every email. Override with env vars if needed. */
export const FROM_EMAIL = process.env.CONSULTANT_EMAIL_FROM || 'support@gigworkersuniverse.com';
export const FROM_NAME = process.env.CONSULTANT_EMAIL_FROM_NAME || 'Gig Workers Universe Support';
export const CC_EMAIL = process.env.CONSULTANT_EMAIL_CC || 'support@gigworkersuniverse.com';

function key(name: string): string {
  return String(name || '').toLowerCase().replace(/[^a-z0-9]/g, '');
}

const LOOKUP: Record<string, string> = Object.fromEntries(
  Object.entries(CONSULTANT_EMAILS).map(([n, e]) => [key(n), e]),
);

/** Addresses for a consultant, and whether they are still the placeholder. */
export function recipientsFor(consultant: string): { to: string[]; placeholder: boolean } {
  const raw = LOOKUP[key(consultant)];
  if (!raw) return { to: [PLACEHOLDER_EMAIL], placeholder: true };
  const to = raw.split(',').map(s => s.trim()).filter(Boolean);
  return to.length ? { to, placeholder: false } : { to: [PLACEHOLDER_EMAIL], placeholder: true };
}

// ---------------------------------------------------------------------------
// Email wording (general draft; edit freely)
// ---------------------------------------------------------------------------

export function emailSubject(consultant: string, month: string): string {
  return `Your GWU Consultant Report for ${month} (${consultant})`;
}

export function emailText(consultant: string, month: string): string {
  return [
    `Hi ${consultant},`,
    '',
    `Please find attached your consultant report for ${month}.`,
    'It lists the companies and members assigned to you, based on the files we received from our carriers for that month.',
    '',
    'Please take a moment to review it. If anything looks incorrect, or you have any questions, simply reply to this email and our team will be happy to help.',
    '',
    'Thank you,',
    'Gig Workers Universe Support',
    FROM_EMAIL,
  ].join('\n');
}

function esc(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

export function emailHtml(consultant: string, month: string): string {
  const c = esc(consultant), m = esc(month);
  return `<!doctype html><html><body style="font-family:Arial,Helvetica,sans-serif;font-size:14px;line-height:1.6;color:#0f172a;">
<p>Hi ${c},</p>
<p>Please find attached your consultant report for <strong>${m}</strong>.<br>
It lists the companies and members assigned to you, based on the files we received from our carriers for that month.</p>
<p>Please take a moment to review it. If anything looks incorrect, or you have any questions, simply reply to this email and our team will be happy to help.</p>
<p>Thank you,<br>Gig Workers Universe Support<br><a href="mailto:${esc(FROM_EMAIL)}">${esc(FROM_EMAIL)}</a></p>
</body></html>`;
}