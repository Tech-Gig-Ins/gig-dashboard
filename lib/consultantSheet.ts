// lib/consultantSheet.ts
//
// Builds the one-consultant workbook (that consultant's tab only, or the FNA
// team tabs) from a month's GWU_Consultant_Report in S3. Shared by:
//   - app/api/consultant/download-sheet  (the per-consultant download)
//   - app/api/consultant/email           (emailing each consultant their file)
// so the emailed attachment is byte-for-byte the same file as the download.

import { S3Client, GetObjectCommand, ListObjectsV2Command } from '@aws-sdk/client-s3';
import ExcelJS from 'exceljs';

const REGION = process.env.MY_AWS_REGION || 'us-east-1';
export const BUCKET = process.env.S3_RAW_BUCKET || 'gig-remittance-raw-prod';

export const s3 = new S3Client({
  region: REGION,
  credentials: {
    accessKeyId: process.env.MY_AWS_ACCESS_KEY_ID!,
    secretAccessKey: process.env.MY_AWS_SECRET_ACCESS_KEY!,
  },
});

/** Thrown for "not found" style problems the route should return as 404. */
export class SheetNotFoundError extends Error {
  available?: string[];
  constructor(message: string, available?: string[]) {
    super(message);
    this.available = available;
  }
}

const MONTH_NAMES = ['January', 'February', 'March', 'April', 'May', 'June',
                     'July', 'August', 'September', 'October', 'November', 'December'];

export function monthToPrefix(label: string): string | null {
  const parts = String(label || '').trim().split(/\s+/);
  if (parts.length !== 2) return null;
  const mi = MONTH_NAMES.findIndex(m => m.toLowerCase() === parts[0].toLowerCase());
  const yr = parseInt(parts[1], 10);
  if (mi < 0 || !Number.isFinite(yr) || yr < 2020 || yr > 2099) return null;
  return `${yr}-${String(mi + 1).padStart(2, '0')}`;
}

async function findReportKey(prefix: string): Promise<string | null> {
  const res = await s3.send(new ListObjectsV2Command({
    Bucket: BUCKET, Prefix: `consultant-outputs/${prefix}/`,
  }));
  for (const obj of res.Contents || []) {
    const name = (obj.Key || '').split('/').pop() || '';
    if (/GWU_Consultant_Report/i.test(name)) return obj.Key!;
  }
  return null;
}

export async function toBuffer(body: any): Promise<Buffer> {
  const chunks: Buffer[] = [];
  for await (const chunk of body) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  }
  return Buffer.concat(chunks);
}

// Tab titles carry a leading emoji (e.g. "\u{1F464} GWU", "\u{1F464} FNA - HUND").
// Compare on the alphanumeric remainder so the client can pass a plain name.
function tabKey(title: string): string {
  return String(title || '').toLowerCase().replace(/[^a-z0-9]/g, '');
}

// True for the individual FNA team tabs: "\u{1F464} FNA - HUND", "\u{1F464} FNA - KOBI", etc.
// The dash after FNA is what tells these apart from the combined report tab.
function isFnaTeamTab(title: string): boolean {
  const bare = String(title || '').replace(/[^\x20-\x7E]/g, '').trim();
  return /^FNA\s*-\s*\S/i.test(bare);
}

// The combined "\u{1F536} FNA Full Report" tab. No dash after FNA. It ships as the
// FIRST sheet of the FNA download so the team total is what opens, with the
// individual breakdowns behind it.
function isFnaFullReportTab(title: string): boolean {
  const bare = String(title || '').replace(/[^\x20-\x7E]/g, '').trim();
  return /^FNA\s+Full\s+Report/i.test(bare);
}

// Windows forbids \ / : * ? " < > | in filenames.
export function safeFilename(name: string): string {
  return name.replace(/[\\/:*?"<>|]/g, '-').replace(/\s+/g, ' ').trim();
}


/** Downloads the month's full report file. Throws SheetNotFoundError if none. */
export async function loadReportBuffer(month: string): Promise<Buffer> {
  const prefix = monthToPrefix(month);
  if (!prefix) throw new SheetNotFoundError(`Could not parse month "${month}"`);
  const reportKey = await findReportKey(prefix);
  if (!reportKey) {
    throw new SheetNotFoundError(`No generated report for ${month}. Generate it first.`);
  }
  const obj = await s3.send(new GetObjectCommand({ Bucket: BUCKET, Key: reportKey }));
  return toBuffer(obj.Body as any);
}

/**
 * Returns the one-consultant .xlsx and its download filename.
 * Pass `reportBuffer` (from loadReportBuffer) to reuse one download, so
 * emailing many consultants fetches the report from S3 only once. Each call
 * loads a fresh workbook from those bytes, exactly like the download does.
 */
export async function buildConsultantWorkbook(
  month: string,
  consultant: string,
  reportBuffer?: Buffer,
): Promise<{ buffer: Buffer; filename: string }> {
  const buf = reportBuffer ?? await loadReportBuffer(month);
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(buf as any);

  // "FNA" is a team, not a person: it collects the FNA Full Report tab plus
  // every "FNA - <name>" tab into a single workbook, each sheet keeping its
  // original name. Every other value resolves to exactly one tab.
  const isTeamFna = tabKey(consultant) === 'fna';

  let keep: typeof wb.worksheets;
  if (isTeamFna) {
    const full = wb.worksheets.filter(ws => isFnaFullReportTab(ws.name));
    const people = wb.worksheets.filter(ws => isFnaTeamTab(ws.name));
    keep = [...full, ...people];
    if (keep.length === 0) {
      throw new SheetNotFoundError(`No FNA team tabs in the ${month} report.`,
        wb.worksheets.map(w => w.name));
    }
  } else {
    const want = tabKey(consultant);
    const target = wb.worksheets.find(ws => tabKey(ws.name) === want)
                || wb.worksheets.find(ws => tabKey(ws.name).endsWith(want));
    if (!target) {
      throw new SheetNotFoundError(`No tab for "${consultant}" in the ${month} report.`,
        wb.worksheets.map(w => w.name));
    }
    keep = [target];
  }

  // Remove everything else. Collect ids first: removing while iterating
  // mutates the worksheets array underneath us.
  const keepIds = new Set(keep.map(ws => ws.id));
  const doomed = wb.worksheets.filter(ws => !keepIds.has(ws.id)).map(ws => ws.id);
  for (const id of doomed) wb.removeWorksheet(id);

  // removeWorksheet preserves the workbook's ORIGINAL tab order, so building
  // `keep` in the wanted order is not enough: FNA Full Report sits after the
  // per-person tabs in the source and would come out last. orderNo forces it.
  keep.forEach((ws, i) => { (ws as any).orderNo = i + 1; });

  const out = await wb.xlsx.writeBuffer();
  const filename = safeFilename(`${isTeamFna ? 'FNA' : consultant} Report ${month}.xlsx`);
  return { buffer: Buffer.from(out as ArrayBuffer), filename };
}