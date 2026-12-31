// lib/consultantEmails.ts
//
// Who each consultant report is emailed to, and the email wording.
//
// HOW TO ADD REAL ADDRESSES
// Put the consultant's tab name exactly as it appears in the report
// (for example "C2G", "FNA - HUND") on the left, and their address on the
// right. Capitals and spaces in the name don't matter. Separate several
// addresses for one consultant with a comma.
//
// Any consultant NOT listed here goes to PLACEHOLDER_EMAIL, so nothing reaches
// a real consultant until their address is added on purpose.

export const PLACEHOLDER_EMAIL = 'testdev@gigworkersuniverse.com';

export const CONSULTANT_EMAILS: Record<string, string> = {
  // From GWU_Consultant_Emails.xlsx (built 2026-12-30). EP6, L SUGARMAN, MJ,
  // Michelle McDonough and NUCK have no address yet, so they go to the placeholder.
  'C2G': 'emonzon@c2gins.com, ashlie.thorpe@corechoice.net',
  'D NIOSI': 'dniosi@gmail.com',
  'FNA - DAN C': 'caroline@fnainsurance.com, eileenc@fnainsurance.com, stephanie@fnainsurance.com',
  'FNA - HUND': 'FNATeamHund@fnainsurance.com',
  'FNA - J FARRON': 'PamelaR@fnainsurance.com, SethWolff@worldinsurance.com, jfarron@fnainsurance.com',
  'FNA - KOBI': 'jkobi@fnainsurance.com, thomas@fnainsurance.com',
  'FNA - LEIN': 'FNATeamRobLein@fnainsurance.com, cschwab@fnainsurance.com',
  'GBP': 'ronny@globalbenefitspartners.com, jeff@globalbenefitspartners.com',
  'JNS': 'nminier@jnscorp.com',
  'Mid Atlantic Resource Group': 'Cheryl.Coger@margfinancial.com, Alan.Salowe@margfinancial.com, Stuart.Schlesinger@margfinancial.com',
  'NORTHSTEAD': 'jharkavy@northstead.com, cdemichele@northstead.com, PHIL@abenefitsolutions.com, rkrasnow@northstead.com',
  'RICH': 'Maja@thecacompanies.com, patrick.scheideler@multilynq.com, christian@thecacompanies.com',
};

/**
 * Tabs that are never emailed. GWU is the house itself, so emailing it would
 * only send our own report to ourselves.
 */
export const NEVER_EMAIL = ['GWU'];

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

/** True for tabs that must never be emailed (see NEVER_EMAIL). */
export function isNeverEmailed(consultant: string): boolean {
  return NEVER_EMAIL.some(n => key(n) === key(consultant));
}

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

// Greeting is a plain "Hello,": tab names like "FNA - DAN C" read badly as a
// name, and many tabs go to several people. The tab is named in the subject.
export function emailText(_consultant: string, month: string): string {
  return [
    'Hello,',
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

export function emailHtml(_consultant: string, month: string): string {
  const m = esc(month);
  return `<!doctype html><html><body style="font-family:Arial,Helvetica,sans-serif;font-size:14px;line-height:1.6;color:#0f172a;">
<p>Hello,</p>
<p>Please find attached your consultant report for <strong>${m}</strong>.<br>
It lists the companies and members assigned to you, based on the files we received from our carriers for that month.</p>
<p>Please take a moment to review it. If anything looks incorrect, or you have any questions, simply reply to this email and our team will be happy to help.</p>
<p>Thank you,<br>Gig Workers Universe Support<br><a href="mailto:${esc(FROM_EMAIL)}">${esc(FROM_EMAIL)}</a></p>
</body></html>`;
}