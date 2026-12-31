// app/api/consultant/email/route.ts
//
// Emails each consultant their own report (the same one-consultant file the
// "Download Excel" list gives), from and CC support@, through Amazon SES.
//
// GET  ?month=December%202026&name=GWU&name=FNA...
//      -> who each consultant would be emailed to, plus this month's send log.
// POST { month, consultant, test?: boolean }
//      -> builds and sends ONE consultant's email. The page loops over the
//         ticked consultants one at a time, so a long list never hits the
//         request time limit and each row shows its own result.
//      test: true sends it only to the placeholder address (testdev@, no CC),
//      subject starting "[TEST]", so the wording and attachment can be checked
//      without reaching the consultant or the support group.
// GWU (the house itself) is never emailed; see NEVER_EMAIL.
//
// Admin and Platform Admin only.

import { NextRequest, NextResponse } from 'next/server';
import { SESv2Client, SendEmailCommand } from '@aws-sdk/client-sesv2';
import { GetObjectCommand, PutObjectCommand } from '@aws-sdk/client-s3';
import { requireAdmin } from '@/lib/auth';
import {
  BUCKET, s3, toBuffer, monthToPrefix, loadReportBuffer,
  buildConsultantWorkbook, SheetNotFoundError,
} from '@/lib/consultantSheet';
import {
  recipientsFor, isNeverEmailed, emailSubject, emailText, emailHtml,
  FROM_EMAIL, FROM_NAME, CC_EMAIL, PLACEHOLDER_EMAIL,
} from '@/lib/consultantEmails';
import { EMAIL_LOGO_CID, EMAIL_LOGO_FILENAME, EMAIL_LOGO_PNG_BASE64 } from '@/lib/emailLogo';

const ses = new SESv2Client({
  region: process.env.MY_AWS_REGION || 'us-east-1',
  credentials: {
    accessKeyId: process.env.MY_AWS_ACCESS_KEY_ID!,
    secretAccessKey: process.env.MY_AWS_SECRET_ACCESS_KEY!,
  },
});

type LogEntry = {
  at: string; by: string; consultant: string; to: string[]; cc: string[];
  test: boolean; ok: boolean; messageId?: string; error?: string;
};

const logKey = (prefix: string) => `consultant-email-log/${prefix}.json`;

async function readLog(prefix: string): Promise<LogEntry[]> {
  try {
    const obj = await s3.send(new GetObjectCommand({ Bucket: BUCKET, Key: logKey(prefix) }));
    const parsed = JSON.parse((await toBuffer(obj.Body as any)).toString('utf8'));
    return Array.isArray(parsed) ? parsed : [];
  } catch (e: any) {
    // A missing log reads as 404, or as 403 when the user has no s3:ListBucket.
    // Both mean "nothing sent yet"; a real permission problem still shows up
    // on the PutObject that follows the first send.
    if (e?.name === 'NoSuchKey' || e?.name === 'AccessDenied'
        || e?.$metadata?.httpStatusCode === 404 || e?.$metadata?.httpStatusCode === 403) return [];
    throw e;
  }
}

async function appendLog(prefix: string, entry: LogEntry): Promise<void> {
  const log = await readLog(prefix);
  log.push(entry);
  await s3.send(new PutObjectCommand({
    Bucket: BUCKET, Key: logKey(prefix),
    Body: JSON.stringify(log, null, 2), ContentType: 'application/json',
  }));
}

// ----- MIME (raw email with an attachment) ---------------------------------

/** Header-safe text: plain ASCII as is, anything else as RFC 2047 UTF-8. */
function hdr(s: string): string {
  return /^[\x20-\x7E]*$/.test(s) ? s : `=?UTF-8?B?${Buffer.from(s, 'utf8').toString('base64')}?=`;
}

function b64lines(buf: Buffer): string {
  return buf.toString('base64').replace(/.{1,76}/g, '$&\r\n');
}

function buildRaw(opts: {
  to: string[]; cc: string[]; subject: string; text: string; html: string;
  filename: string; attachment: Buffer;
}): Buffer {
  const mixed = `mixed_${Date.now().toString(36)}_${Math.random().toString(36).slice(2)}`;
  const alt = `alt_${Math.random().toString(36).slice(2)}`;
  const rel = `rel_${Math.random().toString(36).slice(2)}`;
  const safeName = opts.filename.replace(/"/g, '');
  const lines = [
    `From: ${hdr(FROM_NAME)} <${FROM_EMAIL}>`,
    `To: ${opts.to.join(', ')}`,
    ...(opts.cc.length ? [`Cc: ${opts.cc.join(', ')}`] : []),
    `Reply-To: ${FROM_EMAIL}`,
    `Subject: ${hdr(opts.subject)}`,
    'MIME-Version: 1.0',
    `Content-Type: multipart/mixed; boundary="${mixed}"`,
    '',
    `--${mixed}`,
    // multipart/related holds the message body plus the inline logo it shows.
    `Content-Type: multipart/related; boundary="${rel}"`,
    '',
    `--${rel}`,
    `Content-Type: multipart/alternative; boundary="${alt}"`,
    '',
    `--${alt}`,
    'Content-Type: text/plain; charset=UTF-8',
    'Content-Transfer-Encoding: base64',
    '',
    b64lines(Buffer.from(opts.text, 'utf8')),
    `--${alt}`,
    'Content-Type: text/html; charset=UTF-8',
    'Content-Transfer-Encoding: base64',
    '',
    b64lines(Buffer.from(opts.html, 'utf8')),
    `--${alt}--`,
    '',
    `--${rel}`,
    `Content-Type: image/png; name="${EMAIL_LOGO_FILENAME}"`,
    `Content-ID: <${EMAIL_LOGO_CID}>`,
    `Content-Disposition: inline; filename="${EMAIL_LOGO_FILENAME}"`,
    'Content-Transfer-Encoding: base64',
    '',
    b64lines(Buffer.from(EMAIL_LOGO_PNG_BASE64, 'base64')),
    `--${rel}--`,
    '',
    `--${mixed}`,
    `Content-Type: application/vnd.openxmlformats-officedocument.spreadsheetml.sheet; name="${safeName}"`,
    `Content-Disposition: attachment; filename="${safeName}"`,
    'Content-Transfer-Encoding: base64',
    '',
    b64lines(opts.attachment),
    `--${mixed}--`,
    '',
  ];
  return Buffer.from(lines.join('\r\n'), 'utf8');
}

// ----- Handlers -------------------------------------------------------------

export async function GET(req: NextRequest) {
  const gate = await requireAdmin(req);
  if (gate instanceof NextResponse) return gate;

  const { searchParams } = new URL(req.url);
  const month = searchParams.get('month') || '';
  const prefix = monthToPrefix(month);
  if (!prefix) return NextResponse.json({ error: `Could not parse month "${month}"` }, { status: 400 });

  const recipients: Record<string, { to: string[]; placeholder: boolean }> = {};
  for (const name of searchParams.getAll('name')) {
    if (!isNeverEmailed(name)) recipients[name] = recipientsFor(name);
  }

  let log: LogEntry[] = [];
  let logError: string | undefined;
  try { log = await readLog(prefix); } catch (e: any) { logError = e?.message || 'Could not read the send log'; }

  return NextResponse.json({ month, from: FROM_EMAIL, cc: CC_EMAIL, testTo: PLACEHOLDER_EMAIL, recipients, log, logError });
}

export async function POST(req: NextRequest) {
  const gate = await requireAdmin(req);
  if (gate instanceof NextResponse) return gate;
  const session = gate;

  let body: any;
  try { body = await req.json(); } catch { body = {}; }
  const month = String(body?.month || '');
  const consultant = String(body?.consultant || '').trim();
  const test = body?.test === true;

  const prefix = monthToPrefix(month);
  if (!prefix || !consultant) {
    return NextResponse.json({ error: 'month and consultant are both required' }, { status: 400 });
  }

  if (isNeverEmailed(consultant)) {
    return NextResponse.json(
      { error: `${consultant} is our own tab and is never emailed.` }, { status: 400 }
    );
  }

  // While a Platform Admin is using "View as", the log records the real person.
  const me = session.actualEmail || session.email;
  const { to: realTo, placeholder } = recipientsFor(consultant);
  const to = test ? [PLACEHOLDER_EMAIL] : realTo;
  const cc = test ? [] : [CC_EMAIL].filter(e => !to.includes(e));

  const entry: LogEntry = {
    at: new Date().toISOString(), by: me, consultant, to, cc, test, ok: false,
  };

  try {
    const reportBuffer = await loadReportBuffer(month);
    const { buffer, filename } = await buildConsultantWorkbook(month, consultant, reportBuffer);
    const subject = (test ? '[TEST] ' : '') + emailSubject(consultant, month);
    const raw = buildRaw({
      to, cc, subject,
      text: emailText(consultant, month),
      html: emailHtml(consultant, month),
      filename, attachment: buffer,
    });

    const res = await ses.send(new SendEmailCommand({
      FromEmailAddress: `${FROM_NAME} <${FROM_EMAIL}>`,
      Destination: { ToAddresses: to, CcAddresses: cc.length ? cc : undefined },
      Content: { Raw: { Data: raw } },
    }));
    entry.ok = true;
    entry.messageId = res.MessageId;
  } catch (e: any) {
    entry.error = e instanceof SheetNotFoundError ? e.message : `${e?.name || 'Error'}: ${e?.message || e}`;
    console.error('consultant/email send error:', consultant, entry.error);
  }

  // The send itself is what matters; a log write failure is reported, not fatal.
  let logError: string | undefined;
  try { await appendLog(prefix, entry); } catch (e: any) { logError = e?.message || 'Could not save the send log'; }

  return NextResponse.json({ ...entry, placeholder, logError }, { status: entry.ok ? 200 : 502 });
}

export const runtime = 'nodejs';