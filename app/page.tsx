'use client';

import { useEffect, useState, useRef, useMemo, memo } from 'react';
import { CONSULTANT_ROWS, UNIQUE_CONSULTANTS, REPORT_MONTH, type ConsultantRow } from './data/consultantData';
import * as XLSX from 'xlsx';

// Group name -> consultant lookup (built once from the static consultant data).
// If a group appears under multiple consultants (rare), first one wins.
const GROUP_TO_CONSULTANT: Map<string, string> = new Map();
for (const r of CONSULTANT_ROWS) {
  if (r.normalizedGroup && !GROUP_TO_CONSULTANT.has(r.normalizedGroup)) {
    GROUP_TO_CONSULTANT.set(r.normalizedGroup, r.consultant);
  }
}

function normalizeGroupName(s: string): string {
  return String(s || '').toLowerCase().replace(/[^a-z0-9]/g, '');
}

// Memory-only cache of responses already shown in this browser tab, so a
// month you have already viewed reappears instantly while a fresh copy loads.
// Never written to disk or browser storage. It disappears on reload, and
// logout and View as both reload the page, so it never crosses identities.
const SESSION_CACHE = new Map<string, any>();
const SESSION_CACHE_MAX = 30;
function sessionGet(url: string): any | undefined {
  return SESSION_CACHE.get(url);
}
function sessionPut(url: string, data: any) {
  SESSION_CACHE.delete(url);
  SESSION_CACHE.set(url, data);
  while (SESSION_CACHE.size > SESSION_CACHE_MAX) SESSION_CACHE.delete(SESSION_CACHE.keys().next().value as string);
}

function getConsultantForGroup(group: string): string {
  if (!group || group === '-') return '-';
  const norm = normalizeGroupName(group);
  return GROUP_TO_CONSULTANT.get(norm) || '-';
}

type FileRow = {
  key: string;
  filename: string;
  size: number;
  lastModified: string;
};

type FileContent = {
  headers: string[];
  rows: string[][];
  totalRows: number;
  sheetName?: string;
};

type SearchMatch = {
  fileKey: string;
  filename: string;
  system: string;
  headers: string[];
  rows: string[][];
  matchedTermsPerRow: string[][];
  matchedColumns: string[];
  matchedColumnIndices: number[];
};

type SearchResponse = {
  query: string;
  filesScanned: number;
  filesWithMatches: number;
  totalMatches: number;
  results: SearchMatch[];
};

type TabKey = 'master' | 'all-info' | 'unclassified' | 'consultant' | 'consultant-directory' | 'billing' | 'welfare' | 'users' | 'pa-monitor' | 'ai-monitor' | 'support-pending' | 'support-resolved' | 'other-apps';

type MemberRecord = {
  memberName: string;
  normalizedName: string;
  group: string;
  normalizedGroup: string;
  planName: string;
  anthemId: string;
  payment: string;
  city: string;
  state: string;
  address1: string;
  address2: string;
  email: string;
  phone: string;
  file: string;
  sourceSystem: string;
  coverageTier: string;
};
type ActiveRow = MemberRecord;
type TerminatedRow = MemberRecord & { terminationDate: string };
type NewRow = MemberRecord & { effectiveDate: string };
type FileTimelineEntry = { month: string; present: boolean };
type FileTimeline = { file: string; lastUpdatedMonth: string | null; history: FileTimelineEntry[] };
type MasterData = {
  monthsProcessed: string[];
  activeMembers: ActiveRow[];
  terminatedMembers: TerminatedRow[];
  newMembers: NewRow[];
  latestMonthLabel: string | null;
  previousMonthLabel: string | null;
  latestMonthMissingFiles: string[];
  previousMonthMissingFiles: string[];
  fileTimelines: FileTimeline[];
};
// Master tab: everything except the member lists, from /api/master?view=summary.
type MasterSummary = Omit<MasterData, 'activeMembers' | 'terminatedMembers' | 'newMembers'> & {
  activeCount: number;
  terminatedCount: number;
  newCount: number;
  fingerprint: string;
  fileOptions: string[];
  sourceSystemOptions: string[];
};
// One page of one Master table, from /api/master/query.
type MasterPage<T> = { rows: T[]; matched: number; total: number; page: number; pageSize: number };


// US dollars, two decimals, negatives in parentheses as finance expects.
function fmtUSD(v: number | null | undefined): string {
  if (v === null || v === undefined || !Number.isFinite(Number(v))) return '';
  const n = Number(v);
  const body = Math.abs(n).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  return n < 0 ? `($${body})` : `$${body}`;
}

const MONTH_NAMES = [
  'January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December',
];

const MONTH_LOOKUP: Record<string, number> = {
  jan: 0, january: 0,
  feb: 1, february: 1,
  mar: 2, march: 2,
  apr: 3, april: 3,
  may: 4,
  jun: 5, june: 5,
  jul: 6, july: 6,
  aug: 7, august: 7,
  sep: 8, sept: 8, september: 8,
  oct: 9, october: 9,
  nov: 10, november: 10,
  dec: 11, december: 11,
};

function detectMonthYear(filename: string): { year: number; month: number } | null {
  const lower = filename.toLowerCase();
  const monthNamePattern = /(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)[\s_\-]*(\d{4})/i;
  const m1 = lower.match(monthNamePattern);
  if (m1) {
    const month = MONTH_LOOKUP[m1[1].toLowerCase()];
    const year = parseInt(m1[2], 10);
    if (month !== undefined && year >= 2020 && year <= 2099) return { year, month };
  }
  const monthShortYearPattern = /(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)[\s_\-]*(\d{2})(?!\d)/i;
  const m1b = lower.match(monthShortYearPattern);
  if (m1b) {
    const month = MONTH_LOOKUP[m1b[1].toLowerCase()];
    const yy = parseInt(m1b[2], 10);
    if (month !== undefined && yy >= 20 && yy <= 99) return { year: 2000 + yy, month };
  }
  const usDatePattern = /(\d{1,2})[\-_\/](\d{1,2})[\-_\/](\d{4})/;
  const m2 = filename.match(usDatePattern);
  if (m2) {
    const month = parseInt(m2[1], 10) - 1;
    const year = parseInt(m2[3], 10);
    if (month >= 0 && month <= 11 && year >= 2020 && year <= 2099) return { year, month };
  }
  // Period-separated MM.DD.YYYY (e.g. "All Refresh Enrollments 4.30.2026.csv")
  const usDotDatePattern = /(\d{1,2})\.(\d{1,2})\.(\d{4})/;
  const m2b = filename.match(usDotDatePattern);
  if (m2b) {
    const month = parseInt(m2b[1], 10) - 1;
    const year = parseInt(m2b[3], 10);
    if (month >= 0 && month <= 11 && year >= 2020 && year <= 2099) return { year, month };
  }
  const isoPattern = /(\d{8})/;
  const m3 = filename.match(isoPattern);
  if (m3) {
    const s = m3[1];
    const year = parseInt(s.slice(0, 4), 10);
    const month = parseInt(s.slice(4, 6), 10) - 1;
    if (year >= 2020 && year <= 2099 && month >= 0 && month <= 11) return { year, month };
  }
  const isoDashPattern = /(\d{4})-(\d{1,2})-(\d{1,2})/;
  const m4 = filename.match(isoDashPattern);
  if (m4) {
    const year = parseInt(m4[1], 10);
    const month = parseInt(m4[2], 10) - 1;
    if (year >= 2020 && year <= 2099 && month >= 0 && month <= 11) return { year, month };
  }
  // YYYY-MM or YYYY_MM without a day (e.g. "2026-07 PIOPAC.xls").
  // Negative lookahead prevents this from swallowing full YYYY-MM-DD dates
  // (which are already handled above) or picking up part of a longer number.
  const yearMonthPattern = /(\d{4})[\-_](\d{1,2})(?![\d]|[\-_\/]\d)/;
  const m5 = filename.match(yearMonthPattern);
  if (m5) {
    const year = parseInt(m5[1], 10);
    const month = parseInt(m5[2], 10) - 1;
    if (year >= 2020 && year <= 2099 && month >= 0 && month <= 11) return { year, month };
  }
  return null;
}

// Fallback: detect just a month NAME in the filename (no year attached).
// Used by groupFiles to place files like "Enroll Confidently June.xls" into
// the right month when the year has to be inferred from the S3 upload date.
function detectMonthNameOnly(filename: string): number | null {
  // Standalone month name - word boundary on either side so we don't match
  // "May" inside a random word or "Jun" as part of "junior".
  const m = filename.match(/\b(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\b/i);
  if (!m) return null;
  return MONTH_LOOKUP[m[1].toLowerCase()];
}

// Same strict classification logic as the backend. Returns 'unknown' if none of
// the canonical rules match. Duplicated here so the upload modal can filter the
// All Info files client-side (avoiding an extra S3 round-trip on modal open).
function classifyFile(filename: string): string {
  const lower = filename.toLowerCase();
  const hasRemittance = lower.includes('remittance');
  const hasCredits = lower.includes('credits');

  if (lower.includes('corechoice')) {
    if (lower.includes('t1')) return 'Corechoice T1';
    if (lower.includes('t3')) return 'Corechoice T3';
  }
  if (lower.includes('delta') && lower.includes('dental')) return 'Delta Dental';
  if (lower.includes('nyp') || lower.includes('ny-practice') || lower.includes('ny practice')) return 'NYP Remittance';
  if (lower.includes('enroll confidently') || lower.includes('piopac')) return 'Enroll Confidently or PIOPAC';

  if (lower.includes('cassena')) {
    if (hasCredits) return 'Cassena Credits';
    if (hasRemittance) return 'Cassena Remittance';
  }
  if (lower.includes('bdsb')) {
    if (hasCredits) return 'BDSB Credits';
    if (hasRemittance) return 'BDSB Remittance';
  }
  if (lower.includes('gwu3')) {
    if (hasCredits) return 'GWU3 Credits';
    if (hasRemittance) return 'GWU3 Remittance';
  }
  if (lower.includes('northstead')) {
    if (hasCredits) return 'Northstead Credits';
    if (hasRemittance) return 'Northstead Remittance';
  }
  if (lower.includes('ep6')) return 'EP6 Remittance';
  if (/\bgig\b/i.test(filename) || lower.includes('_gig_') || lower.startsWith('gig')) {
    if (hasCredits) return 'Gig Credits';
    if (hasRemittance) return 'Gig Remittance';
  }
  if (lower.includes('refresh')) return 'Refresh';
  return 'unknown';
}

// Files with these extensions are shown in All Info but excluded from Master
// Dashboard analysis (they show an "EXCLUDED" tag next to their size).
function isExcludedByExtension(filename: string): boolean {
  const lower = filename.toLowerCase();
  return lower.endsWith('.pdf') || lower.endsWith('.zip');
}

function monthKey(year: number, month: number): string {
  return `${year}-${String(month).padStart(2, '0')}`;
}

function monthLabel(year: number, month: number): string {
  return `${MONTH_NAMES[month]} ${year}`;
}

// CAREFUL: monthKey() above is ZERO-based (July 2026 -> "2026-06") because it is
// built from JS month indices. The inclusion manifests in S3 are CALENDAR-based
// (July 2026 -> "manifests/2026-07.json"), matching what the Lambda computes.
// Both conversions live here so the two numbering schemes never get crossed.
function manifestMonthKey(year: number, month: number): string {
  return `${year}-${String(month + 1).padStart(2, '0')}`;
}

// "July 2026" -> "2026-07". Returns null if the label isn't parseable.
function labelToManifestMonth(label: string): string | null {
  const parts = label.trim().split(/\s+/);
  if (parts.length !== 2) return null;
  const mi = MONTH_LOOKUP[parts[0].toLowerCase()];
  const yr = parseInt(parts[1], 10);
  if (mi === undefined || !Number.isFinite(yr)) return null;
  return manifestMonthKey(yr, mi);
}


function prettifySystemName(raw: string): string {
  const map: Record<string, string> = {
    enrollconfidently: 'Enroll Confidently',
    deltadental: 'Delta Dental',
    tpa: 'TPA',
    ep6: 'EP6',
    gig: 'GIG',
    decisely: 'Decisely',
    northstead: 'Northstead',
    refresh: 'Refresh',
  };
  return map[raw.toLowerCase()] || raw.charAt(0).toUpperCase() + raw.slice(1);
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function formatDate(iso: string): string {
  const d = new Date(iso);
  return d.toLocaleDateString('en-US', { year: 'numeric', month: 'short', day: 'numeric' });
}

type DoubleGrouped = {
  [monthKey: string]: {
    label: string;
    year: number;
    month: number;
    systems: { [systemName: string]: FileRow[] };
  };
};

// System-first grouping used by the All Info browse view (Source -> Month -> Files).
type SystemGrouped = {
  [systemName: string]: {
    displayName: string;
    totalFiles: number;
    months: {
      [monthKey: string]: {
        label: string;
        year: number;
        month: number;
        files: FileRow[];
      };
    };
  };
};

function groupFilesBySystem(files: FileRow[]): SystemGrouped {
  const result: SystemGrouped = {};
  for (const file of files) {
    const sysMatch = file.key.match(/^carrier=([^/]+)\//);
    const system = sysMatch ? sysMatch[1] : 'unknown';
    const detected = detectMonthYear(file.filename);
    let year: number, month: number;
    if (detected) {
      year = detected.year;
      month = detected.month;
    } else {
      const d = new Date(file.lastModified);
      year = d.getFullYear();
      month = d.getMonth();
    }
    const label = monthLabel(year, month);
    const mKey = monthKey(year, month);
    if (!result[system]) {
      result[system] = { displayName: prettifySystemName(system), totalFiles: 0, months: {} };
    }
    if (!result[system].months[mKey]) {
      result[system].months[mKey] = { label, year, month, files: [] };
    }
    result[system].months[mKey].files.push(file);
    result[system].totalFiles++;
  }
  return result;
}

// Canonical list of the 17 files expected each month. Kept in sync with the
// backend list in app/api/master/route.ts. Used to group files in the All Info
// tab by their classified label, and by the upload modal.
const CANONICAL_FILES = [
  'Cassena Remittance',
  'Cassena Credits',
  'EP6 Remittance',
  'NYP Remittance',
  'BDSB Remittance',
  'BDSB Credits',
  'Corechoice T1',
  'Corechoice T3',
  'Gig Remittance',
  'Gig Credits',
  'Delta Dental',
  'GWU3 Remittance',
  'GWU3 Credits',
  'Northstead Remittance',
  'Northstead Credits',
  'Refresh',
  'Enroll Confidently or PIOPAC',
];

function groupFiles(files: FileRow[]): DoubleGrouped {
  const result: DoubleGrouped = {};
  for (const file of files) {
    // Group by canonical file label (Cassena Remittance, BDSB Credits, Refresh, etc.)
    // instead of the S3 carrier folder (gig, tpa, decisely, ...). Files that don't
    // classify cleanly land in 'unknown' and appear at the bottom under "Unclassified".
    const system = classifyFile(file.filename);
    const detected = detectMonthYear(file.filename);
    let year: number, month: number;
    if (detected) {
      year = detected.year;
      month = detected.month;
    } else {
      const uploadDate = new Date(file.lastModified);
      const monthOnly = detectMonthNameOnly(file.filename);
      if (monthOnly !== null) {
        // Filename mentions a month name but no year (e.g. "Enroll Confidently June.xls").
        // Infer the year from the upload date: usually the current year, but if the
        // detected month is later than the upload month, roll back a year (a "December"
        // file uploaded in February belongs to the previous December).
        month = monthOnly;
        year = uploadDate.getFullYear();
        if (month > uploadDate.getMonth()) year -= 1;
      } else {
        // Fall back to the S3 upload date so files with no date info still land in
        // some month block alongside dated files.
        year = uploadDate.getFullYear();
        month = uploadDate.getMonth();
      }
    }
    const label = monthLabel(year, month);
    const mKey = monthKey(year, month);
    if (!result[mKey]) result[mKey] = { label, year, month, systems: {} };
    if (!result[mKey].systems[system]) result[mKey].systems[system] = [];
    result[mKey].systems[system].push(file);
  }
  return result;
}

function highlight(text: string, terms: string[]): React.ReactNode {
  if (!terms || terms.length === 0 || !text) return text;
  const escaped = terms.filter(t => t && t.length > 0).map(t => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  if (escaped.length === 0) return text;
  const re = new RegExp(`(${escaped.join('|')})`, 'gi');
  const parts = text.split(re);
  return (
    <>
      {parts.map((part, i) => {
        const isMatch = escaped.some(t => part.toLowerCase() === t.toLowerCase());
        if (isMatch) {
          return (
            <mark key={i} style={{ background: 'rgba(var(--warn-rgb), 0.3)', color: 'var(--text-strong)', padding: '0 2px', borderRadius: '3px' }}>
              {part}
            </mark>
          );
        }
        return <span key={i}>{part}</span>;
      })}
    </>
  );
}

// ===== View as, per tab =====
// A "View as" tab keeps the account it is viewing as in sessionStorage, which
// belongs to that one tab, and sends it as the x-view-as header on every
// /api/ request. Other tabs never see it, so you can be yourself in one tab and
// view as someone else in another. It holds an email and an expiry only.
const VIEW_AS_KEY = 'gwu-view-as';
function readViewAs(): { email: string; expiresAt: number } | null {
  try {
    const v = JSON.parse(window.sessionStorage.getItem(VIEW_AS_KEY) || 'null');
    if (v && typeof v.email === 'string' && v.expiresAt > Date.now()) return v;
    window.sessionStorage.removeItem(VIEW_AS_KEY);
  } catch { /* storage unavailable */ }
  return null;
}
function clearViewAs() {
  try { window.sessionStorage.removeItem(VIEW_AS_KEY); } catch { /* ignore */ }
}
if (typeof window !== 'undefined' && !(window as any).__gwuViewAs) {
  (window as any).__gwuViewAs = true;
  // A new View as tab receives its target in the URL fragment (never sent to
  // the server), stores it for this tab, then removes it from the address bar.
  const m = window.location.hash.match(/^#view-as=([^&]+)&exp=(\d+)$/);
  if (m) {
    try {
      window.sessionStorage.setItem(VIEW_AS_KEY, JSON.stringify({ email: decodeURIComponent(m[1]), expiresAt: Number(m[2]) }));
    } catch { /* ignore */ }
    window.history.replaceState(null, '', window.location.pathname + window.location.search);
  }
  // Installed before React renders, so even the first request carries it.
  const original = window.fetch.bind(window);
  window.fetch = (input: RequestInfo | URL, init?: RequestInit) => {
    const v = readViewAs();
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    if (!v || !url.includes('/api/')) return original(input, init);
    const headers = new Headers(init?.headers || (input instanceof Request ? input.headers : undefined));
    headers.set('x-view-as', v.email);
    return original(input, { ...init, headers });
  };

  // PA Monitor. A View as tab that is reloaded or reopened records "Resumed";
  // one that is closed, reloaded or navigated away records "Ended" as it goes.
  // keepalive lets the browser finish that request after the tab is gone.
  // (Exit clears View as before closing, so it is not recorded twice.)
  if (!m && readViewAs()) {
    window.fetch('/api/impersonate', { method: 'PATCH' }).catch(() => {});
  }
  window.addEventListener('pagehide', () => {
    if (!readViewAs()) return;
    try { window.fetch('/api/impersonate?reason=closed', { method: 'DELETE', keepalive: true }).catch(() => {}); } catch { /* ignore */ }
  });
}

// ===== Support =====
// Daily AI support summaries, pushed by the Apps Script and shown unchanged.
type SupportDay = { date: string; pending: number; resolved: number; emails: number; totalMessages: number };
type SupportItem = { subject: string; msgCount: number; summary: string; isOpen: boolean };
type SupportReport = {
  date: string; dayLabel: string; emails: number; totalMessages: number; busiest: string; items: SupportItem[];
  previous?: { emails: number; totalMessages: number; pending: number; resolved: number } | null; // the day before, from the server
};
type SupportIndex = {
  days: SupportDay[]; latestDate: string | null; pending: boolean; resolved: boolean;
  since: string | null; viewed: { pending: string[]; resolved: string[] };
};

// One figure for the selected day, compared with the day before it.
// Default (unresolved emails, total messages): more or the same is bad, so a
//   red up arrow; fewer is a green down arrow.
// higherIsBetter (resolved emails): more or the same is good, so a green up
//   arrow; fewer is a red down arrow.
function SupportStat({ label, value, prev, higherIsBetter = false }: {
  label: string; value: number; prev: number | null; higherIsBetter?: boolean;
}) {
  const cur = Number(value);
  const before = prev === null || prev === undefined ? NaN : Number(prev);
  const diff = Number.isFinite(cur) && Number.isFinite(before) ? cur - before : null;
  // Is the change good news? Equal counts as good only when higher is better.
  const good = diff === null ? null : higherIsBetter ? diff >= 0 : diff < 0;
  const arrow = diff === null ? null
    : <span className={`sup-stat-arrow ${good ? 'good' : 'bad'}`} aria-label={diff >= 0 ? 'up' : 'down'}>
        {diff >= 0 ? '\u25B2' : '\u25BC'}
      </span>;
  const text = diff === null ? 'No summary for yesterday'
    : diff === 0 ? 'Same as yesterday'
    : diff > 0 ? `${diff} more than yesterday` : `${-diff} fewer than yesterday`;
  return (
    <div className="sup-stat">
      <div className="sup-stat-label">{label}</div>
      <div className="sup-stat-value">{Number.isFinite(cur) ? cur : '-'}{arrow}</div>
      <span className={`sup-stat-trend ${diff === null || diff === 0 ? 'flat' : good ? 'good' : 'bad'}`}>{text}</span>
    </div>
  );
}

const MONTHS_LONG = ['January','February','March','April','May','June','July','August','September','October','November','December'];

// Month calendar. Days with a summary are clickable. A coloured mark (amber
// Pending, green Resolved) shows days with entries you have not opened yet on
// this page; it clears once you open that day.
function SupportCalendar({ days, selected, page, onSelect, isUnseen }: {
  days: SupportDay[]; selected: string | null; page: 'pending' | 'resolved'; onSelect: (d: string) => void;
  isUnseen: (date: string) => boolean;
}) {
  const byDate = useMemo(() => new Map(days.map(d => [d.date, d])), [days]);
  const start = selected || days[0]?.date || new Date().toISOString().slice(0, 10);
  const [ym, setYm] = useState(start.slice(0, 7));
  useEffect(() => { if (selected) setYm(selected.slice(0, 7)); }, [selected]);
  const [y, m] = ym.split('-').map(Number);
  const lead = new Date(y, m - 1, 1).getDay();
  const count = new Date(y, m, 0).getDate();
  const shift = (delta: number) => {
    const d = new Date(y, m - 1 + delta, 1);
    setYm(`${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`);
  };
  const cells: (string | null)[] = [...Array(lead).fill(null)];
  for (let d = 1; d <= count; d++) cells.push(`${ym}-${String(d).padStart(2, '0')}`);
  return (
    <div className="sup-cal">
      <div className="sup-cal-head">
        <button className="sup-cal-nav" onClick={() => shift(-1)} aria-label="Previous month">&#8249;</button>
        <span>{MONTHS_LONG[m - 1]} {y}</span>
        <button className="sup-cal-nav" onClick={() => shift(1)} aria-label="Next month">&#8250;</button>
      </div>
      <div className="sup-cal-grid">
        {['S', 'M', 'T', 'W', 'T', 'F', 'S'].map((d, i) => <span key={i} className="sup-cal-dow">{d}</span>)}
        {cells.map((date, i) => {
          if (!date) return <span key={i} />;
          const info = byDate.get(date);
          const n = info ? (page === 'pending' ? info.pending : info.resolved) : 0;
          return (
            <button
              key={i}
              className={`sup-cal-day ${info ? 'has' : ''} ${selected === date ? 'sel' : ''}`}
              disabled={!info}
              onClick={() => info && onSelect(date)}
              title={info ? `${info.pending} pending, ${info.resolved} resolved${n > 0 && isUnseen(date) ? ' (not opened yet)' : ''}` : 'No summary'}
            >
              {Number(date.slice(8))}
              {n > 0 && isUnseen(date) && <span className={`sup-cal-mark ${page}`} />}
            </button>
          );
        })}
      </div>
    </div>
  );
}

// ===== Assistant =====
// Chat panel that slides in from the right. Answers come from /api/assistant
// (Claude on Amazon Bedrock, running as the signed-in person). Page changes
// are done straight away; data changes are shown as a card and only happen
// when the person clicks Confirm, using the normal API.
type AssistantAction =
  | { type: 'navigate'; page: string; month?: string; date?: string; sheet?: string; search?: string; filters?: Record<string, string> }
  | { type: 'download'; kind: 'key' | 'consultant_sheet' | 'welfare'; key?: string; filename?: string; month?: string; consultant?: string }
  | { type: 'confirm'; tool: string; input: any; summary: string };
type AssistantMsg = { role: 'user' | 'assistant'; text: string; actions?: AssistantAction[]; trace?: { label: string; ok: boolean }[] };
const ASSISTANT_PAGE_NAMES: Record<string, string> = {
  'master': 'Dashboard > Master', 'all-info': 'Dashboard > All Records', 'unclassified': 'Dashboard > Unclassified Files',
  'consultant': 'Consultant Report > Monthly', 'consultant-directory': 'Consultant Report > Directory',
  'billing': 'Billing > CardPointe_Refresh', 'welfare': 'Billing > Welfare', 'users': 'Activity > Users',
  'pa-monitor': 'Activity > PA Monitor', 'ai-monitor': 'Monitor > AI Assistant', 'support-pending': 'Support > Pending', 'support-resolved': 'Support > Resolved',
  'other-apps': 'Other Apps',
};

// Renders the assistant's text: paragraphs, **bold**, bullet and numbered
// lists, and | tables |. Builds React elements only (no raw HTML), so text
// from the model can never inject markup.
function renderInline(text: string, key: string): React.ReactNode[] {
  return text.split(/(\*\*[^*]+\*\*)/g).map((part, i) =>
    part.startsWith('**') && part.endsWith('**') && part.length > 4
      ? <strong key={`${key}-${i}`}>{part.slice(2, -2)}</strong>
      : <span key={`${key}-${i}`}>{part}</span>);
}
function splitRow(line: string): string[] {
  return line.trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map(c => c.trim());
}
function AssistantMarkdown({ text }: { text: string }) {
  const lines = text.replace(/\r/g, '').split('\n');
  const blocks: React.ReactNode[] = [];
  let i = 0, k = 0;
  while (i < lines.length) {
    const line = lines[i];
    // Code block: ``` ... ``` shown as-is, keeping indentation.
    if (/^\s*```/.test(line)) {
      const code: string[] = [];
      i++;
      while (i < lines.length && !/^\s*```/.test(lines[i])) { code.push(lines[i]); i++; }
      i++;
      blocks.push(<pre key={k++} className="asst-code"><code>{code.join('\n')}</code></pre>);
      continue;
    }
    // Table: a | row | followed by a | --- | separator.
    if (/^\s*\|.*\|\s*$/.test(line) && i + 1 < lines.length && /^\s*\|?\s*:?-{2,}/.test(lines[i + 1])) {
      const head = splitRow(line);
      const rows: string[][] = [];
      i += 2;
      while (i < lines.length && /^\s*\|.*\|\s*$/.test(lines[i])) { rows.push(splitRow(lines[i])); i++; }
      blocks.push(
        <div key={k++} className="asst-table-wrap">
          <table className="asst-table">
            <thead><tr>{head.map((h, j) => <th key={j}>{renderInline(h, `h${j}`)}</th>)}</tr></thead>
            <tbody>{rows.map((r, ri) => <tr key={ri}>{head.map((_, j) => <td key={j}>{renderInline(r[j] || '', `c${ri}-${j}`)}</td>)}</tr>)}</tbody>
          </table>
        </div>);
      continue;
    }
    // Lists: "- item", "* item" or "1. item".
    if (/^\s*([-*]|\d+\.)\s+/.test(line)) {
      const ordered = /^\s*\d+\.\s+/.test(line);
      const items: string[] = [];
      while (i < lines.length && /^\s*([-*]|\d+\.)\s+/.test(lines[i])) { items.push(lines[i].replace(/^\s*([-*]|\d+\.)\s+/, '')); i++; }
      const Tag = ordered ? 'ol' : 'ul';
      blocks.push(<Tag key={k++} className="asst-list-md">{items.map((it, j) => <li key={j}>{renderInline(it, `l${k}-${j}`)}</li>)}</Tag>);
      continue;
    }
    if (line.trim() === '') { i++; continue; }
    // Paragraph: consecutive plain lines.
    const para: string[] = [];
    while (i < lines.length && lines[i].trim() !== '' && !/^\s*\|.*\|\s*$/.test(lines[i]) && !/^\s*([-*]|\d+\.)\s+/.test(lines[i]) && !/^\s*```/.test(lines[i])) { para.push(lines[i]); i++; }
    blocks.push(<p key={k++}>{para.map((pl, j) => <span key={j}>{j > 0 && <br />}{renderInline(pl, `p${k}-${j}`)}</span>)}</p>);
  }
  return <div className="asst-md">{blocks}</div>;
}

function AssistantPanel({ open, onClose, page, firstName, fullName, onNavigate, onDownload, onBulkInclude, onChanged }: {
  open: boolean; onClose: () => void; page: string; firstName: string; fullName: string;
  onNavigate: (a: { page: string; month?: string; date?: string; sheet?: string; search?: string; filters?: Record<string, string> }) => void;
  // Starts a download the same way the page's Download buttons do.
  onDownload: (a: { kind: string; key?: string; filename?: string; month?: string; consultant?: string }) => void;
  // Include all / Exclude all for a month, using the page's own button logic. Returns how many files changed.
  onBulkInclude: (month: string, included: boolean) => Promise<number>;
  // Told what changed, so the page refreshes only that (never a full reset).
  onChanged: (tool: string, input: any, response: any) => void;
}) {
  const [msgs, setMsgs] = useState<AssistantMsg[]>([]);
  const [input, setInput] = useState('');
  const [busy, setBusy] = useState(false);
  const [cards, setCards] = useState<Record<string, { state: 'running' | 'done' | 'failed' | 'cancelled'; note?: string }>>({});
  const [wide, setWide] = useState(false);
  // The attached file stays in the browser; the assistant only sees its name and
  // size. It is uploaded on Confirm, to the destination the assistant proposed.
  const [attachments, setAttachments] = useState<File[]>([]);
  // One id per chat panel session, so the Monitor can group a conversation.
  const convId = useRef(`${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`);
  const logOutcome = (change: string, result: 'confirmed' | 'cancelled' | 'failed', detail = '') => {
    fetch('/api/assistant-log', { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ convId: convId.current, change, result, detail }) }).catch(() => {});
  };
  const fileRef = useRef<HTMLInputElement>(null);
  const sizeText = (n: number) => n < 1024 * 1024 ? `${Math.max(1, Math.round(n / 1024))} KB` : `${(n / 1024 / 1024).toFixed(1)} MB`;
  const listRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  useEffect(() => { listRef.current?.scrollTo({ top: 1e9, behavior: 'smooth' }); }, [msgs, busy, cards]);
  useEffect(() => { if (open) setTimeout(() => inputRef.current?.focus(), 200); }, [open]);

  async function send(text: string) {
    const typed = text.trim();
    if ((!typed && attachments.length === 0) || busy) return;
    const q = (typed || 'I attached files.') + attachments.map(f => `\n[Attached file: ${f.name}, ${sizeText(f.size)}]`).join('');
    const history = [...msgs.map(m => ({ role: m.role, text: m.text })), { role: 'user' as const, text: q }];
    setMsgs(prev => [...prev, { role: 'user', text: q }]);
    setInput('');
    setBusy(true);
    try {
      const res = await fetch('/api/assistant', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ history, page, convId: convId.current }),
      });
      const d = await res.json().catch(() => ({}));
      const actions: AssistantAction[] = Array.isArray(d.actions) ? d.actions : [];
      const trace = Array.isArray(d.trace) ? d.trace : [];
      setMsgs(prev => [...prev, { role: 'assistant', text: d.reply || d.error || `Something went wrong (${res.status}).`, actions, trace }]);
      actions.filter(a => a.type === 'navigate').forEach(a => onNavigate(a as any));
      actions.filter(a => a.type === 'download').forEach(a => onDownload(a as any));
    } catch {
      setMsgs(prev => [...prev, { role: 'assistant', text: 'I could not reach the server. Please try again.' }]);
    } finally {
      setBusy(false);
    }
  }

  async function confirm(id: string, a: Extract<AssistantAction, { type: 'confirm' }>): Promise<boolean> {
    setCards(prev => ({ ...prev, [id]: { state: 'running' } }));
    let uploadedNames: string[] = [];
    try {
      let res: Response;
      if (a.tool === 'grant_welfare_access') {
        res = await fetch('/api/access-grants', { method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ email: a.input?.email, days: Number(a.input?.days) }) });
      } else if (a.tool === 'revoke_welfare_access') {
        res = await fetch(`/api/access-grants?email=${encodeURIComponent(a.input?.email || '')}`, { method: 'DELETE' });
      } else if (a.tool === 'upload_attachment') {
        // Same requests as the page's own upload controls.
        const i = a.input || {};
        const pick = (name?: string) => attachments.find(f => f.name === name)
          || (name ? attachments.find(f => f.name.toLowerCase().includes(String(name).toLowerCase())) : undefined);
        const fd = new FormData();
        let attachment: File | undefined;
        if (i.destination === 'billing_sources') {
          // The server needs the CardConnect and Refresh files together.
          const cc = pick(i.cardconnect_file), rf = pick(i.refresh_file);
          if (!cc || !rf) throw new Error(`both source files must still be attached (${!cc ? `CardConnect "${i.cardconnect_file || '?'}" is missing` : ''}${!cc && !rf ? ', ' : ''}${!rf ? `Refresh "${i.refresh_file || '?'}" is missing` : ''}). Attach them again and ask once more`);
          uploadedNames = [cc.name, rf.name];
          fd.append('month', i.month); fd.append('cardconnect', cc); fd.append('refresh', rf);
        } else {
          attachment = attachments.length === 1 && !i.file ? attachments[0] : pick(i.file);
          if (!attachment) throw new Error(`the attached file ${i.file ? `"${i.file}" ` : ''}is not attached any more. Attach it again and ask once more`);
          uploadedNames = [attachment.name];
        }
        if (i.destination === 'billing_sources') {
          res = await fetch('/api/billing/upload-sources', { method: 'POST', body: fd });
        } else if (i.destination === 'all_records' && attachment) {
          const [mn, yr] = String(i.month).split(' ');
          fd.append('file', attachment);
          fd.append('canonicalLabel', i.label);
          fd.append('month', String(['January','February','March','April','May','June','July','August','September','October','November','December'].indexOf(mn)));
          fd.append('year', yr);
          if (i.if_exists === 'add_new' || i.if_exists === 'replace') fd.append('override', 'true');
          if (i.if_exists === 'replace' && i.replace_key) fd.append('overrideKey', i.replace_key);
          res = await fetch('/api/master/upload', { method: 'POST', body: fd });
        } else if (i.destination === 'billing_chat' && attachment) {
          fd.append('month', i.month); fd.append('name', fullName || 'Dashboard user');
          fd.append('comments', String(i.message || '')); fd.append('file', attachment);
          res = await fetch('/api/billing/updates', { method: 'POST', body: fd });
        } else {
          fd.append('month', i.month); fd.append('files', attachment as File);
          res = await fetch('/api/consultant/upload', { method: 'POST', body: fd });
        }
        if (res.status === 409) {
          const d409 = await res.json().catch(() => ({}));
          const names = (d409.existingKeys || []).map((k: string) => k.split('/').pop()).join(', ');
          throw new Error(`a file for that carrier and month already exists (${names}). Tell me to replace it or to keep both`);
        }
      } else if (a.tool === 'set_month_inclusion') {
        const n = await onBulkInclude(String(a.input?.month), !!a.input?.included);
        res = new Response(JSON.stringify({ changed: n }), { status: 200 });
      } else if (a.tool === 'post_billing_message') {
        const fd = new FormData();
        fd.append('month', a.input?.month); fd.append('name', fullName || 'Dashboard user'); fd.append('comments', String(a.input?.message || ''));
        res = await fetch('/api/billing/updates', { method: 'POST', body: fd });
      } else if (a.tool === 'approve_billing_file') {
        res = await fetch('/api/billing/approve', { method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ key: a.input?.key, month: a.input?.month }) });
      } else if (a.tool === 'remove_billing_approval') {
        res = await fetch(`/api/billing/approve?month=${encodeURIComponent(a.input?.month || '')}`, { method: 'DELETE' });
      } else if (a.tool === 'generate_billing_report') {
        res = await fetch('/api/billing/generate', { method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ month: a.input?.month }) });
      } else if (a.tool === 'generate_consultant_report') {
        res = await fetch('/api/consultant/generate', { method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ curr_month: a.input?.month }) });
      } else if (a.tool === 'move_file') {
        // Same request as the Move dialog on All Records.
        res = await fetch('/api/files/rename', { method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(a.input) });
      } else {
        res = await fetch('/api/manifest', { method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ month: a.input?.month, key: a.input?.key, included: !!a.input?.included }) });
      }
      const d = await res.json().catch(() => ({}));
      if (a.tool === 'move_file' && res.status === 409) {
        throw new Error(`a file named "${String(d.conflictKey || '').split('/').pop()}" already exists. Ask me to move it again and replace that file if you want to`);
      }
      if (!res.ok) throw new Error(d.error || `Failed (${res.status})`);
      if (a.tool === 'move_file' && d.deleteError) {
        throw new Error(`copied, but the original could not be removed (${d.deleteError}), so both files now exist`);
      }
      setCards(prev => ({ ...prev, [id]: { state: 'done' } }));
      setMsgs(prev => [...prev, { role: 'assistant', text: `Done: ${a.summary}${a.tool === 'set_month_inclusion' ? ` (${(d as any).changed ?? 0} file(s) changed)` : ''}.` }]);
      if (a.tool === 'upload_attachment' && uploadedNames.length) setAttachments(prev => prev.filter(f => !uploadedNames.includes(f.name)));
      onChanged(a.tool, a.input, d);
      logOutcome(a.summary, 'confirmed');
      return true;
    } catch (e: any) {
      setCards(prev => ({ ...prev, [id]: { state: 'failed', note: e.message } }));
      setMsgs(prev => [...prev, { role: 'assistant', text: `That did not go through: ${e.message}` }]);
      logOutcome(a.summary, 'failed', e.message || '');
      return false;
    }
  }

  // Confirm every open card of one reply, in order; stops at the first failure.
  async function confirmAll(i: number, list: AssistantAction[]) {
    for (let j = 0; j < list.length; j++) {
      const a = list[j];
      if (a.type !== 'confirm' || cards[`${i}-${j}`]) continue;
      const ok = await confirm(`${i}-${j}`, a);
      if (!ok) break;
    }
  }

  const suggestions = ['How many active members are there?', 'Open Support > Pending', 'Search Master for Murphy'];
  return (
    <aside className={`asst-panel ${open ? 'open' : ''} ${wide ? 'wide' : ''}`} aria-hidden={!open}>
      <div className="asst-head">
        <div>
          <div className="asst-title">AI Assistant</div>
          <div className="asst-sub">Asks the dashboard for you. Changes always need your Confirm.</div>
        </div>
        <div className="asst-head-btns">
          <button className="asst-close" onClick={() => setWide(w => !w)} title={wide ? 'Narrow the panel' : 'Widen the panel for tables'}
                  aria-label={wide ? 'Narrow the panel' : 'Widen the panel'}>{wide ? '\u21E5' : '\u21E4'}</button>
          <button className="asst-close" onClick={onClose} aria-label="Close assistant">&#10005;</button>
        </div>
      </div>
      <div className="asst-list" ref={listRef}>
        {msgs.length === 0 && (
          <div className="asst-welcome">
            <p>Hi {firstName || 'there'}. Ask me about members, files, support emails or reports, or tell me which page to open.</p>
            <div className="asst-suggest">
              {suggestions.map(sug => <button key={sug} onClick={() => send(sug)}>{sug}</button>)}
            </div>
          </div>
        )}
        {msgs.map((m, i) => (
          <div key={i} className={`asst-msg ${m.role}`}>
            <div className="asst-bubble">{m.role === 'assistant' ? <AssistantMarkdown text={m.text} /> : m.text}</div>
            {/* What the assistant looked up for this answer. No lines means it answered without checking. */}
            {m.role === 'assistant' && m.trace && (
              <div className="asst-trace">
                {m.trace.length === 0
                  ? <span className="asst-trace-none">No lookups for this answer</span>
                  : m.trace.filter(t => !t.label.startsWith('Opened ')).map((t, j) => (
                      <span key={j} className={t.ok ? '' : 'bad'}>{'\u2192'} {t.label}</span>
                    ))}
              </div>
            )}
            {(m.actions || []).filter(a => a.type === 'confirm').length > 1 &&
              (m.actions || []).some((a, j) => a.type === 'confirm' && !cards[`${i}-${j}`]) && (
              <button className="asst-confirm-all" onClick={() => confirmAll(i, m.actions || [])}>
                Confirm all {(m.actions || []).filter((a, j) => a.type === 'confirm' && !cards[`${i}-${j}`]).length}, in order
              </button>
            )}
            {(m.actions || []).map((a, j) => {
              const id = `${i}-${j}`;
              if (a.type === 'download') {
                return <div key={id} className="asst-chip">Downloading {a.filename || (a.kind === 'consultant_sheet' ? `${a.consultant} sheet, ${a.month}` : a.kind === 'welfare' ? `Welfare, ${a.month}` : 'file')}</div>;
              }
              if (a.type === 'navigate') {
                return <div key={id} className="asst-chip">Opened {ASSISTANT_PAGE_NAMES[a.page] || a.page}{a.month ? `, ${a.month}` : ''}{a.date ? `, ${a.date}` : ''}{a.sheet ? `, sheet ${a.sheet}` : ''}{typeof a.search === 'string' ? (a.search ? `, searched "${a.search}"` : ', search cleared') : ''}</div>;
              }
              const c = cards[id];
              return (
                <div key={id} className="asst-confirm">
                  <div className="asst-confirm-label">Needs your confirmation</div>
                  <div className="asst-confirm-text">{a.summary}</div>
                  {!c && (
                    <div className="asst-confirm-btns">
                      <button className="asst-yes" onClick={() => confirm(id, a)}>Confirm</button>
                      <button className="asst-no" onClick={() => {
                        setCards(prev => ({ ...prev, [id]: { state: 'cancelled' } }));
                        logOutcome(a.summary, 'cancelled');
                        setMsgs(prev => [...prev, { role: 'assistant', text: `Cancelled: ${a.summary}.` }]);
                      }}>Cancel</button>
                    </div>
                  )}
                  {c?.state === 'running' && <div className="asst-confirm-state asst-thinking"><span className="asst-spinner" aria-hidden="true" />Working...</div>}
                  {c?.state === 'done' && <div className="asst-confirm-state ok">{'\u2713'} Done</div>}
                  {c?.state === 'failed' && <div className="asst-confirm-state bad">Failed: {c.note}</div>}
                  {c?.state === 'cancelled' && <div className="asst-confirm-state">Cancelled</div>}
                </div>
              );
            })}
          </div>
        ))}
        {busy && (
          <div className="asst-msg assistant">
            <div className="asst-bubble asst-thinking"><span className="asst-spinner" aria-hidden="true" />Thinking...</div>
          </div>
        )}
      </div>
      {attachments.map(f => (
        <div key={f.name} className="asst-attach-chip">
          <span>{'\u{1F4CE}'} {f.name} ({sizeText(f.size)})</span>
          <button onClick={() => setAttachments(prev => prev.filter(x => x !== f))} aria-label={`Remove ${f.name}`}>&#10005;</button>
        </div>
      ))}
      <div className="asst-disclaimer">AI can make mistakes. Please double check all responses.</div>
      <form className="asst-input" onSubmit={(e) => { e.preventDefault(); send(input); }}>
        <input ref={fileRef} type="file" multiple hidden
               onChange={(e) => {
                 const picked = Array.from(e.target.files || []);
                 if (picked.length) setAttachments(prev => [...prev.filter(p => !picked.some(n => n.name === p.name)), ...picked]);
                 e.target.value = '';
               }} />
        <button type="button" className="asst-clip" onClick={() => fileRef.current?.click()}
                title="Attach a file" aria-label="Attach a file">{'\u{1F4CE}'}</button>
        <textarea
          ref={inputRef}
          value={input}
          rows={2}
          placeholder="Ask about the dashboard..."
          onChange={(e) => setInput(e.target.value)}
          onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); send(input); } }}
        />
        <button type="submit" disabled={busy || (!input.trim() && attachments.length === 0)}>Send</button>
      </form>
    </aside>
  );
}

// ===== Other Apps =====
// Other apps run by Gig Workers Universe. Each icon is loaded from the app's
// own site, trying a large icon first, then favicon.ico, then the first letter.
const OTHER_APPS = [
  {
    name: 'Claims Tracker',
    description: 'Chat interface with Dickinson Group.',
    url: 'https://claimstracker.gigworkersuniverse.com/',
  },
  {
    name: 'Plans - AI Chatbot',
    description: 'AI chat to look up information about all the plans we provide.',
    url: 'https://main.d3iehifcl1udbf.amplifyapp.com/',
  },
];
function AppIcon({ url, name }: { url: string; name: string }) {
  const origin = new URL(url).origin;
  const candidates = [`${origin}/apple-touch-icon.png`, `${origin}/icon.png`, `${origin}/favicon.ico`];
  const [i, setI] = useState(0);
  if (i >= candidates.length) {
    return <div className="app-icon app-icon-letter" aria-hidden="true">{name.charAt(0)}</div>;
  }
  return (
    <img className="app-icon" src={candidates[i]} alt="" onError={() => setI(i + 1)} />
  );
}

// Sidebar sections. A separate component so opening or closing a section only
// redraws the sidebar, not the whole dashboard.
type RailItem = { key: TabKey; label: string; locked: boolean; countdown: string; dot?: boolean };
type RailSection = { id: string; label: string; items: RailItem[]; page?: TabKey };
const SidebarNav = memo(function SidebarNav({ sections, activeTab, onSelect }: {
  sections: RailSection[];
  activeTab: TabKey;
  onSelect: (k: TabKey) => void;
}) {
  // Dashboard starts open, because Master is the first page. Whenever the
  // current page changes, its section opens so the highlight is visible.
  const [open, setOpen] = useState<Record<string, boolean>>({ dashboard: true });
  useEffect(() => {
    const sec = sections.find(sc => sc.items.some(i => i.key === activeTab));
    if (sec) setOpen(prev => (prev[sec.id] ? prev : { ...prev, [sec.id]: true }));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeTab]);
  return (
    <div className="rail-nav">
      {sections.map(sec => {
        // A section that is a single page (Other Apps) is one direct link.
        if (sec.page) {
          return (
            <div key={sec.id} className="rail-section">
              <button
                className={`rail-section-btn rail-section-link ${activeTab === sec.page ? 'holds-active active' : ''}`}
                onClick={() => onSelect(sec.page!)}
              >
                <span>{sec.label}</span>
              </button>
            </div>
          );
        }
        const isOpen = !!open[sec.id];
        const holdsActive = sec.items.some(n => n.key === activeTab);
        return (
          <div key={sec.id} className="rail-section">
            <button
              className={`rail-section-btn ${holdsActive ? 'holds-active' : ''}`}
              onClick={() => setOpen(prev => ({ ...prev, [sec.id]: !prev[sec.id] }))}
              aria-expanded={isOpen}
            >
              <span>{sec.label}{sec.items.some(n => n.dot) && <span className="rail-dot" aria-label="new" />}</span>
              <span className={`rail-chevron ${isOpen ? 'open' : ''}`} aria-hidden="true">&#9662;</span>
            </button>
            <div className={`rail-items ${isOpen ? 'open' : ''}`}>
              <div className="rail-items-inner">
                {sec.items.map(n => (
                  <button
                    key={n.key}
                    className={`rail-btn rail-sub ${activeTab === n.key ? 'active' : ''} ${n.locked ? 'locked' : ''} ${n.dot ? 'has-dot' : ''}`}
                    onClick={() => { if (!n.locked) onSelect(n.key); }}
                    disabled={n.locked}
                    tabIndex={isOpen ? 0 : -1}
                    title={n.locked
                      ? 'Welfare is locked. An administrator must grant you access, for between 1 and 7 days.'
                      : n.countdown ? `Welfare access expires in ${n.countdown}` : n.label}
                  >
                    <span className="rail-btn-label">{n.label}{n.dot && <span className="rail-dot" aria-label="new" />}</span>
                    {n.locked && <span className="rail-lock" aria-label="locked">&#128274;</span>}
                    {!n.locked && n.countdown && <span className="rail-countdown">{n.countdown}</span>}
                  </button>
                ))}
              </div>
            </div>
          </div>
        );
      })}
    </div>
  );
});

export default function Dashboard() {
  const [mounted, setMounted] = useState(false);
  // "Files missing" panels above each Master table: closed until clicked.
  const [missingOpen, setMissingOpen] = useState<Record<string, boolean>>({});
  // Colour theme: 'light' (default) or 'dark'. layout.tsx applies the saved
  // choice before first paint; this keeps the toggle in step with it.
  const [theme, setTheme] = useState<'light' | 'dark'>('light');
  useEffect(() => {
    setTheme(document.documentElement.getAttribute('data-theme') === 'dark' ? 'dark' : 'light');
  }, []);
  function toggleTheme() {
    const next = theme === 'dark' ? 'light' : 'dark';
    document.documentElement.setAttribute('data-theme', next);
    try { window.localStorage.setItem('gwu-theme', next); } catch { /* storage unavailable */ }
    setTheme(next);
  }
  // All Info state (list of files)
  const [grouped, setGrouped] = useState<DoubleGrouped>({});
  const [allFilesRaw, setAllFilesRaw] = useState<FileRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [totalFiles, setTotalFiles] = useState(0);

  const [activeTab, setActiveTab] = useState<TabKey>('master');

  // The left rail is the only navigation, grouped into sections that start
  // closed. "staff" means Admin or Platform Admin. Members never see staff
  // items, and the server refuses them anyway; hiding is for clarity only.
  // Welfare is the one exception: a Member with an active grant sees it.
  type NavItem = { key: TabKey; label: string; staff?: boolean; adminOnly?: boolean; paOnly?: boolean };
  const NAV_SECTIONS: Array<{ id: string; label: string; staff?: boolean; page?: TabKey; items: NavItem[] }> = [
    { id: 'dashboard', label: 'Dashboard', items: [
      { key: 'master',       label: 'Master' },
      { key: 'all-info',     label: 'All Records' },
      { key: 'unclassified', label: 'Unclassified Files' },
    ] },
    { id: 'consultant', label: 'Consultant Report', items: [
      { key: 'consultant',           label: 'Monthly' },
      { key: 'consultant-directory', label: 'Directory' },
    ] },
    { id: 'billing', label: 'Billing', items: [
      { key: 'billing', label: 'CardPointe_Refresh' },
      { key: 'welfare', label: 'Welfare', staff: true },
    ] },
    { id: 'activity', label: 'Activity', staff: true, items: [
      { key: 'users', label: 'Users' },
      { key: 'pa-monitor', label: 'PA Monitor', adminOnly: true },
    ] },
    // Platform Admin only: hidden from everyone else, and in View as tabs.
    { id: 'monitor', label: 'Monitor', items: [
      { key: 'ai-monitor', label: 'AI Assistant', paOnly: true },
    ] },
    { id: 'support', label: 'Support', items: [
      { key: 'support-pending',  label: 'Pending' },
      { key: 'support-resolved', label: 'Resolved' },
    ] },
    { id: 'other-apps', label: 'Other Apps', page: 'other-apps', items: [
      { key: 'other-apps', label: 'Other Apps' },
    ] },
  ];

  // Set true when the deployed build no longer matches the one this tab loaded.
  const [updateAvailable, setUpdateAvailable] = useState(false);

  const [selectedFile, setSelectedFile] = useState<FileRow | null>(null);
  const [fileContent, setFileContent] = useState<FileContent | null>(null);
  const [contentLoading, setContentLoading] = useState(false);
  const [contentError, setContentError] = useState<string | null>(null);

  // All Info search state
  const [searchInput, setSearchInput] = useState('');
  const [searchQuery, setSearchQuery] = useState('');
  const [searchResults, setSearchResults] = useState<SearchResponse | null>(null);
  const [searching, setSearching] = useState(false);
  const [searchError, setSearchError] = useState<string | null>(null);
  const debounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  // Inclusion manifest state. Keyed by CALENDAR month ("2026-07"), value is the
  // set of included S3 keys for that month. This is the single gate that decides
  // which files count toward Master Dashboard and Consultant Report numbers.
  const [includedByMonth, setIncludedByMonth] = useState<Record<string, Set<string>>>({});
  const [manifestMonthsLoaded, setManifestMonthsLoaded] = useState<Set<string>>(new Set());
  // Keyed by S3 key, true while a toggle POST is in flight for that file.
  const [includeSaving, setIncludeSaving] = useState<Record<string, boolean>>({});
  const [includeError, setIncludeError] = useState<string>('');

  // ===== Move / reclassify a file (admin only) =====
  // Nothing reads file contents to decide what a file is: classifyFile() and
  // detectMonthYear() both parse the FILENAME. So changing a file's carrier or
  // month is a rename, and /api/files/rename does copy -> verify -> delete.
  const MOVE_LABELS = [
    'Cassena Remittance', 'Cassena Credits',
    'GWU3 Remittance', 'GWU3 Credits',
    'BDSB Remittance', 'BDSB Credits',
    'Northstead Remittance', 'Northstead Credits',
    'Gig Remittance', 'Gig Credits',
    'EP6 Remittance', 'Enroll Confidently or PIOPAC',
    'Corechoice T1', 'Corechoice T3',
    'Refresh', 'Delta Dental', 'NYP Remittance',
  ];
  const [moveFile, setMoveFile] = useState<FileRow | null>(null);
  const [moveLabel, setMoveLabel] = useState('');
  const [moveMonth, setMoveMonth] = useState(new Date().getMonth());
  const [moveYear, setMoveYear] = useState(new Date().getFullYear());
  const [moveBusy, setMoveBusy] = useState(false);
  const [moveError, setMoveError] = useState<string | null>(null);

  function openMoveDialog(file: FileRow) {
    const detected = detectMonthYear(file.filename);
    setMoveFile(file);
    setMoveLabel(classifyFile(file.filename) || '');
    setMoveMonth(detected ? detected.month : new Date().getMonth());
    setMoveYear(detected ? detected.year : new Date().getFullYear());
    setMoveError(null);
  }

  // Preview of the resulting name, matching what the server builds.
  function movePreviewName(): string {
    if (!moveFile || !moveLabel) return '';
    const n = moveFile.filename;
    const dot = n.lastIndexOf('.');
    const ext = dot >= 0 ? n.slice(dot).toLowerCase() : '';
    return `${moveLabel} ${MONTH_NAMES[moveMonth]} ${moveYear}${ext}`;
  }

  async function submitMove(overwrite = false) {
    if (!moveFile || !moveLabel) return;
    setMoveBusy(true);
    setMoveError(null);
    try {
      const res = await fetch('/api/files/rename', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          sourceKey: moveFile.key,
          canonicalLabel: moveLabel,
          month: moveMonth,
          year: moveYear,
          overwrite,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (res.status === 409 && !overwrite) {
        setMoveError(`A file named "${data.conflictKey?.split('/').pop()}" already exists. Move again to replace it.`);
        return;
      }
      if (!res.ok) throw new Error(data.error || `Move failed (${res.status})`);
      if (data.deleteError) {
        setMoveError(`Copied, but the original could not be removed: ${data.deleteError}. Both files now exist.`);
        return;
      }
      setMoveFile(null);
      // Inclusion state moves with the file, so reload both listings.
      setManifestMonthsLoaded(new Set());
      setIncludedByMonth({});
      setMasterData(null);
      setMasterSummary(null);
      await loadAllFilesData();
    } catch (e: any) {
      setMoveError(e.message || 'Move failed');
    } finally {
      setMoveBusy(false);
    }
  }


  // Master dashboard state
  const [masterData, setMasterData] = useState<MasterData | null>(null);
  const [masterLoading, setMasterLoading] = useState(false);
  const [masterError, setMasterError] = useState<string | null>(null);

  // Upload files modal state
  type UploadRowStatus =
    | { kind: 'idle' }
    | { kind: 'uploading' }
    | { kind: 'success'; renamedTo: string; overridden: boolean }
    | { kind: 'error'; message: string };
  const [uploadModalOpen, setUploadModalOpen] = useState(false);
  const now = new Date();
  const [uploadMonth, setUploadMonth] = useState<number>(now.getMonth());
  const [uploadYear, setUploadYear] = useState<number>(now.getFullYear());
  const [uploadRowFiles, setUploadRowFiles] = useState<Record<string, File | null>>({});
  const [uploadRowStatus, setUploadRowStatus] = useState<Record<string, UploadRowStatus>>({});

  // Master search uses a "draft" input + a "committed" query (only updates on Search click / Enter)
  const [masterSearchInput, setMasterSearchInput] = useState('');
  const [masterSearch, setMasterSearch] = useState('');

  // Additional Search panel (open/closed) on the Master tab
  const [filterDrawerOpen, setFilterDrawerOpen] = useState(false);

  // Filter draft state (what user is editing in the drawer)
  type PaymentFilter = { lt: string; gt: string; eq: string };
  type FilterState = {
    group: string;
    planName: string;
    anthemId: string;
    payment: PaymentFilter;
    city: string;
    state: string;
    address1: string;
    address2: string;
    email: string;
    phone: string;
    file: string;
    sourceSystem: string;
    coverageTier: string;
    terminationDate: string;
    effectiveDate: string;
  };
  const emptyFilter: FilterState = {
    group: '', planName: '', anthemId: '', payment: { lt: '', gt: '', eq: '' },
    city: '', state: '', address1: '', address2: '', email: '', phone: '',
    file: '', sourceSystem: '', coverageTier: '', terminationDate: '', effectiveDate: '',
  };
  const [draftFilters, setDraftFilters] = useState<FilterState>(emptyFilter);
  const [appliedFilters, setAppliedFilters] = useState<FilterState>(emptyFilter);

  // Sort state per Master Dashboard table (independent for Active / Terminated / New).
  // null = unsorted (backend default order). Toggle cycles: unsorted -> default-dir -> reverse -> unsorted.
  type SortState = { column: string; direction: 'asc' | 'desc' } | null;
  const [activeSort, setActiveSort] = useState<SortState>(null);
  const [terminatedSort, setTerminatedSort] = useState<SortState>(null);
  const [newSort, setNewSort] = useState<SortState>(null);

  // Sort-in-progress spinner state per table. Set to true briefly on each sort click for visual feedback.
  const [activeSorting, setActiveSorting] = useState(false);
  const [terminatedSorting, setTerminatedSorting] = useState(false);
  const [newSorting, setNewSorting] = useState(false);

  // ===== Master tab: search, filters, sorting and paging run on the server =====
  // The browser only holds the summary (months, missing files, filter options)
  // and one page of each table. See app/api/master/query/route.ts.
  const MASTER_PAGE_SIZE = 100;
  type MasterTableKey = 'active' | 'terminated' | 'new';
  const [masterSummary, setMasterSummary] = useState<MasterSummary | null>(null);
  const [masterSummaryLoading, setMasterSummaryLoading] = useState(false);
  const [masterSummaryError, setMasterSummaryError] = useState<string | null>(null);
  const [masterPages, setMasterPages] = useState<{
    active: MasterPage<ActiveRow> | null;
    terminated: MasterPage<TerminatedRow> | null;
    new: MasterPage<NewRow> | null;
  }>({ active: null, terminated: null, new: null });
  const [masterPageNum, setMasterPageNum] = useState<Record<MasterTableKey, number>>({ active: 1, terminated: 1, new: 1 });
  const [masterTableLoading, setMasterTableLoading] = useState<Record<MasterTableKey, boolean>>({ active: false, terminated: false, new: false });


  // One table page. The fingerprint ties the page to the summary's data; a 409
  // means that version expired, so the summary is reloaded.
  function loadMasterTable(table: MasterTableKey, sort: SortState, page: number, signal: AbortSignal) {
    if (!masterSummary) return;
    setMasterTableLoading(prev => ({ ...prev, [table]: true }));
    fetch('/api/master/query', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        fp: masterSummary.fingerprint, table, search: masterSearch,
        filters: appliedFilters, sort, page, pageSize: MASTER_PAGE_SIZE,
      }),
      signal,
    })
      .then((res) => {
        if (res.status === 409) { setMasterSummary(null); return null; }
        if (!res.ok) throw new Error(`Master query failed: ${res.status}`);
        return res.json();
      })
      .then((p) => {
        if (p) setMasterPages(prev => ({ ...prev, [table]: p }));
        setMasterTableLoading(prev => ({ ...prev, [table]: false }));
      })
      .catch((e: any) => {
        if (e?.name === 'AbortError') return; // a newer request replaced this one
        setMasterSummaryError(e.message || 'Failed to load master table');
        setMasterTableLoading(prev => ({ ...prev, [table]: false }));
      });
  }

  // A new search or filter starts every table at page 1; a new sort resets its own table.
  useEffect(() => {
    setMasterPageNum(p => (p.active === 1 && p.terminated === 1 && p.new === 1) ? p : { active: 1, terminated: 1, new: 1 });
  }, [masterSearch, appliedFilters]);
  useEffect(() => { setMasterPageNum(p => p.active === 1 ? p : { ...p, active: 1 }); }, [activeSort]);
  useEffect(() => { setMasterPageNum(p => p.terminated === 1 ? p : { ...p, terminated: 1 }); }, [terminatedSort]);
  useEffect(() => { setMasterPageNum(p => p.new === 1 ? p : { ...p, new: 1 }); }, [newSort]);

  // Each table refetches only when something affecting it changes. Typing in
  // the search or filter boxes changes nothing here until Search or Apply.
  useEffect(() => {
    if (activeTab !== 'master' || !masterSummary) return;
    const c = new AbortController();
    loadMasterTable('active', activeSort, masterPageNum.active, c.signal);
    return () => c.abort();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeTab, masterSummary, masterSearch, appliedFilters, activeSort, masterPageNum.active]);
  useEffect(() => {
    if (activeTab !== 'master' || !masterSummary) return;
    const c = new AbortController();
    loadMasterTable('terminated', terminatedSort, masterPageNum.terminated, c.signal);
    return () => c.abort();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeTab, masterSummary, masterSearch, appliedFilters, terminatedSort, masterPageNum.terminated]);
  useEffect(() => {
    if (activeTab !== 'master' || !masterSummary) return;
    const c = new AbortController();
    loadMasterTable('new', newSort, masterPageNum.new, c.signal);
    return () => c.abort();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeTab, masterSummary, masterSearch, appliedFilters, newSort, masterPageNum.new]);

  function renderMasterPager(table: MasterTableKey) {
    const p = masterPages[table];
    if (!p || p.matched <= p.pageSize) return null;
    const pages = Math.ceil(p.matched / p.pageSize);
    const from = (p.page - 1) * p.pageSize + 1;
    const to = Math.min(p.page * p.pageSize, p.matched);
    const go = (n: number) => setMasterPageNum(prev => ({ ...prev, [table]: Math.min(Math.max(1, n), pages) }));
    return (
      <div className="master-pager">
        <button className="master-pager-btn" disabled={p.page <= 1} onClick={() => go(1)}>First</button>
        <button className="master-pager-btn" disabled={p.page <= 1} onClick={() => go(p.page - 1)}>Previous</button>
        <span className="master-pager-info">
          {from.toLocaleString()} to {to.toLocaleString()} of {p.matched.toLocaleString()}
        </span>
        <button className="master-pager-btn" disabled={p.page >= pages} onClick={() => go(p.page + 1)}>Next</button>
        <button className="master-pager-btn" disabled={p.page >= pages} onClick={() => go(pages)}>Last</button>
      </div>
    );
  }

  // Consultant tab state
  const [consultantSearchInput, setConsultantSearchInput] = useState('');
  const [consultantSearch, setConsultantSearch] = useState('');
  const [consultantFilterOpen, setConsultantFilterOpen] = useState(false);
  type ConsultantFilterState = { consultant: string; group: string };
  const emptyConsultantFilter: ConsultantFilterState = { consultant: '', group: '' };
  const [draftConsultantFilters, setDraftConsultantFilters] = useState<ConsultantFilterState>(emptyConsultantFilter);
  const [appliedConsultantFilters, setAppliedConsultantFilters] = useState<ConsultantFilterState>(emptyConsultantFilter);

  // === Consultant tab state (Lambda-driven report) ===
  // The 10-slot upload checklist is gone. Inclusion is set in All Info and stored
  // in manifests/{YYYY-MM}.json; the Lambda parses whatever that manifest lists.
  type ConsultantMonth = { prefix: string; label: string; hasReport: boolean; hasDirectory: boolean; complete: boolean; generatedAt: string | null };
  type ConsultantSheetCell = {
    v: string;
    bg?: string; fg?: string; b?: boolean; i?: boolean;
    a?: 'left' | 'center' | 'right';
    bl?: string; br?: string; bt?: string; bb?: string;
    rs?: number; cs?: number; hidden?: boolean;
  };
  type ConsultantSheet = { name: string; cells: ConsultantSheetCell[][]; columnWidths: number[] };
  type ConsultantFileView = { s3Key: string; filename: string; lastModified: string | null; sheets: ConsultantSheet[] };
  type ConsultantReportResp = {
    month: string; monthPrefix: string;
    report: ConsultantFileView | null;
    directory: ConsultantFileView | null;
    message?: string;
  };

  const [consultantSelectedMonth, setConsultantSelectedMonth] = useState<string>('');
  const [consultantMonthsList, setConsultantMonthsList] = useState<ConsultantMonth[]>([]);
  const [consultantMonthsLoading, setConsultantMonthsLoading] = useState(false);
  const [consultantReportView, setConsultantReportView] = useState<ConsultantReportResp | null>(null);
  const [consultantReportLoading, setConsultantReportLoading] = useState(false);
  const [consultantGenerating, setConsultantGenerating] = useState(false);
  const [consultantOpError, setConsultantOpError] = useState<string>('');
  const [consultantDownloading, setConsultantDownloading] = useState(false);

  // Signed-in identity, from /api/auth/me. Null until the first fetch resolves.
  type AuthUser = {
    authenticated: boolean; email: string; firstName: string;
    lastName: string; fullName: string; isAdmin: boolean; isPlatformAdmin?: boolean;
    isImpersonating?: boolean; actualEmail?: string;
  };
  const [authUser, setAuthUser] = useState<AuthUser | null>(null);

  // ===== PA Monitor (Admin only) =====
  type PaEvent = { at: string; actor: string; actingAs: string; action: string; detail: string; inferred?: boolean };
  const [paDays, setPaDays] = useState<string[] | null>(null);
  const [paDate, setPaDate] = useState<string | null>(null);
  const [paEvents, setPaEvents] = useState<PaEvent[] | null>(null);
  const [paError, setPaError] = useState<string | null>(null);

  useEffect(() => {
    if (activeTab !== 'pa-monitor' || !authUser?.isAdmin) return;
    fetch('/api/pa-monitor')
      .then(r => (r.ok ? r.json() : Promise.reject(new Error(`Failed (${r.status})`))))
      .then((d: { days: string[] }) => {
        setPaDays(d.days);
        setPaDate(prev => prev && d.days.includes(prev) ? prev : d.days[0] || null);
      })
      .catch((e: any) => setPaError(e.message || 'Failed to load'));
  }, [activeTab, authUser?.isAdmin]);

  useEffect(() => {
    if (activeTab !== 'pa-monitor' || !paDate) return;
    setPaEvents(null);
    fetch(`/api/pa-monitor?date=${paDate}`)
      .then(r => (r.ok ? r.json() : Promise.reject(new Error(`Failed (${r.status})`))))
      .then((d: { events: PaEvent[] }) => setPaEvents(d.events))
      .catch((e: any) => setPaError(e.message || 'Failed to load'));
  }, [activeTab, paDate]);

  // ===== Monitor > AI Assistant (Platform Admin only) =====
  type AiLogEntry = {
    kind: 'exchange' | 'outcome'; at: string; user: string; actingAs: string | null; convId: string;
    page?: string; question?: string; answer?: string; lookups?: string[]; proposed?: string[]; opened?: string[];
    ms?: number; error?: string | null; change?: string; result?: 'confirmed' | 'cancelled' | 'failed'; detail?: string;
  };
  const [aiDays, setAiDays] = useState<string[] | null>(null);
  const [aiDate, setAiDate] = useState<string | null>(null);
  const [aiEntries, setAiEntries] = useState<AiLogEntry[] | null>(null);
  const [aiError, setAiError] = useState<string | null>(null);
  const [aiPerson, setAiPerson] = useState('');
  const [aiText, setAiText] = useState('');
  const isRealPa = !!(authUser?.isPlatformAdmin && !authUser?.isImpersonating);
  useEffect(() => {
    if (activeTab !== 'ai-monitor' || !isRealPa) return;
    fetch('/api/assistant-log')
      .then(r => (r.ok ? r.json() : Promise.reject(new Error(`Failed (${r.status})`))))
      .then((d: { days: string[] }) => { setAiDays(d.days); setAiDate(prev => prev && d.days.includes(prev) ? prev : d.days[0] || null); })
      .catch((e: any) => setAiError(e.message || 'Failed to load'));
  }, [activeTab, isRealPa]);
  useEffect(() => {
    if (activeTab !== 'ai-monitor' || !aiDate || !isRealPa) return;
    setAiEntries(null);
    fetch(`/api/assistant-log?date=${aiDate}`)
      .then(r => (r.ok ? r.json() : Promise.reject(new Error(`Failed (${r.status})`))))
      .then((d: { entries: AiLogEntry[] }) => setAiEntries(d.entries))
      .catch((e: any) => setAiError(e.message || 'Failed to load'));
  }, [activeTab, aiDate, isRealPa]);

  // ===== Assistant =====
  const [assistantOpen, setAssistantOpen] = useState(false);
  // A sheet the assistant asked for. Applied once that page's report has loaded,
  // because changing the month reloads the report first.
  const [assistantSheet, setAssistantSheet] = useState<{ page: string; sheet: string; month?: string } | null>(null);
  // A Welfare Excel the assistant asked for: saved once that month's figures load.
  const [pendingWelfareDownload, setPendingWelfareDownload] = useState<string | null>(null);

  // ===== Support pages =====
  const [supportIndex, setSupportIndex] = useState<SupportIndex | null>(null);
  const [supportDate, setSupportDate] = useState<string | null>(null);
  const [supportReport, setSupportReport] = useState<SupportReport | null>(null);
  const [supportLoading, setSupportLoading] = useState(false);
  const [supportError, setSupportError] = useState<string | null>(null);
  const supportPage: 'pending' | 'resolved' | null =
    activeTab === 'support-pending' ? 'pending' : activeTab === 'support-resolved' ? 'resolved' : null;

  // Days, latest date and this person's dots. Checked at sign-in, then every 15 minutes.
  useEffect(() => {
    if (!authUser?.authenticated) return;
    const load = () => fetch('/api/support')
      .then(r => (r.ok ? r.json() : null))
      .then((d: SupportIndex | null) => { if (d) setSupportIndex(d); })
      .catch(() => {});
    load();
    const t = setInterval(load, 15 * 60 * 1000);
    return () => clearInterval(t);
  }, [authUser?.authenticated]);

  // Each Support page opens on the latest day.
  useEffect(() => {
    if (supportPage && !supportDate && supportIndex?.latestDate) setSupportDate(supportIndex.latestDate);
  }, [supportPage, supportDate, supportIndex?.latestDate]);

  // The selected day's report (shown at once if already loaded this session).
  useEffect(() => {
    if (!supportPage || !supportDate) return;
    const url = `/api/support?date=${supportDate}`;
    const cached = sessionGet(url);
    if (cached) setSupportReport(cached);
    setSupportLoading(!cached);
    setSupportError(null);
    fetch(url)
      .then(async r => {
        const d = await r.json().catch(() => ({}));
        if (!r.ok) throw new Error(d.error || `Failed (${r.status})`);
        setSupportReport(d);
        sessionPut(url, d);
      })
      .catch((e: any) => { setSupportError(e.message || 'Failed to load'); setSupportReport(null); })
      .finally(() => setSupportLoading(false));
  }, [supportPage, supportDate]);

  // Once a day's summary is on screen, record it as opened for this page (on
  // every device). That clears its calendar mark, and the sidebar dot when it
  // is the newest day.
  useEffect(() => {
    if (!supportPage || !supportReport || !supportIndex) return;
    const date = supportReport.date;
    if (date !== supportDate || supportIndex.viewed[supportPage].includes(date)) return;
    setSupportIndex(prev => prev ? {
      ...prev,
      viewed: { ...prev.viewed, [supportPage]: [...prev.viewed[supportPage], date] },
      [supportPage]: date === prev.latestDate ? false : prev[supportPage],
    } : prev);
    fetch('/api/support/seen', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ page: supportPage, date }),
    }).catch(() => {});
  }, [supportPage, supportDate, supportReport, supportIndex]);

  // (Master summary effect lives here so it can wait for the signed-in user.)
  // Summary: loaded when the Master tab opens, and again after any upload,
  // move or include toggle (those set it back to null).
  useEffect(() => {
    // Wait until /api/auth/me has confirmed the session (renewing an expired
    // token if needed). This effect is declared before the fetch wrapper that
    // retries 401s, so without this the first load of the day failed.
    if (!authUser?.authenticated) return;
    if (activeTab !== 'master' || masterSummary !== null) return;
    let cancelled = false;
    setMasterSummaryLoading(true);
    setMasterSummaryError(null);
    fetch('/api/master?view=summary')
      .then((res) => {
        if (!res.ok) throw new Error(`Master API failed: ${res.status}`);
        return res.json();
      })
      .then((d: MasterSummary) => {
        if (cancelled) return;
        setMasterSummary(d);
        setMasterSummaryLoading(false);
      })
      .catch((e: any) => {
        if (cancelled) return;
        setMasterSummaryError(e.message || 'Failed to load master data');
        setMasterSummaryLoading(false);
      });
    return () => { cancelled = true; };
  }, [activeTab, masterSummary, authUser?.authenticated]);
  // Nothing renders until the session is confirmed, so a signed-out visitor
  // never sees dashboard chrome or triggers data fetches.
  const [authChecked, setAuthChecked] = useState(false);

  // Technical controls - uploads, Move, billing approve, reset - are open to
  // platform admins as well as admins; the server's requireAdmin accepts both.
  // The Welfare GRANT panel deliberately stays strictly isAdmin, or a platform
  // admin could grant themselves the access this separation exists to withhold.
  const canManage = Boolean(authUser?.isAdmin || authUser?.isPlatformAdmin);

  // ===== Impersonation (testing aid) =====
  // Lets one person see the dashboard as any role without a second login.
  // Deliberately NOT a security control: impersonating an admin confers that
  // admin's powers. The banner exists so the current identity is never in doubt.
  // Registered dashboard users, for both pickers. Sourced from Cognito, so it
  // is whoever has actually signed in.
  type DirUser = {
    email: string; name: string; role: string; enabled: boolean;
    createdAt?: string | null;
    lastActive?: string | null;
    welfare?: { status: 'always' | 'active' | 'expired' | 'revoked' | 'none'; at?: string };
  };

  // Users & Roles tab. Order is highest role first. The text must match what
  // the server actually enforces; update it whenever a permission changes.
  const ROLE_ORDER = ['Admin', 'Platform Admin', 'Member'];
  const ROLE_CAN_DO: Record<string, string[]> = {
    'Admin': [
      'Access to all tabs',
      'Upload, move and include files',
      'Generate consultant reports',
      'Upload and approve billing files',
      'Permanent Welfare access',
      'Provide and revoke Welfare access',
    ],
    'Platform Admin': [
      'All Admin permissions, excluding Welfare',
      'Proxy as any user for up to 1 hour',
      'Welfare access only when provided by an Admin',
      'Cannot provide Welfare access',
    ],
    'Member': [
      'Access to all tabs, excluding Welfare',
      'Download reports',
      'Upload billing update files',
      'Welfare access only when provided by an Admin',
    ],
  };
  const [dirUsers, setDirUsers] = useState<DirUser[] | null>(null);
  const [dirError, setDirError] = useState<string | null>(null);

  async function loadUsers() {
    try {
      const res = await fetch('/api/users', { cache: 'no-store' });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) { setDirError(body.error || 'Could not load users'); return; }
      setDirUsers(body.users || []);
      setDirError(null);
    } catch {
      setDirError('Could not load users');
    }
  }

  // Fresh list each time the Users & Roles tab opens, so new sign-ins and
  // grant changes show without a page reload.
  useEffect(() => {
    if (activeTab === 'users' && canManage) loadUsers();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeTab, canManage]);

  const [impOpen, setImpOpen] = useState(false);
  const [impEmail, setImpEmail] = useState('');
  const [impBusy, setImpBusy] = useState(false);
  const [impError, setImpError] = useState<string | null>(null);

  // Opens View as in a NEW tab; this tab stays as you. The tab is opened
  // straight away, during the click, so the browser does not block it.
  async function startImpersonation(emailArg?: string) {
    const email = (emailArg ?? impEmail).trim();
    if (!email || impBusy) return;
    const tab = window.open('', '_blank');
    setImpBusy(true);
    setImpError(null);
    try {
      const res = await fetch('/api/impersonate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email }),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body.error || `Failed (${res.status})`);
      const expiresAt = Date.now() + (Number(body.expiresInSeconds) || 3600) * 1000;
      const url = `${window.location.origin}/#view-as=${encodeURIComponent(email)}&exp=${expiresAt}`;
      if (tab) tab.location.href = url;
      else window.location.href = url; // pop-ups blocked: use this tab instead
    } catch (e: any) {
      if (tab) tab.close();
      setImpError(e.message || 'Could not switch account');
    } finally {
      setImpBusy(false);
    }
  }

  // Ends View as in this tab: records it, then closes the tab (or, if the
  // browser will not close it, reloads it as you).
  async function stopImpersonation() {
    setImpBusy(true);
    try { await fetch('/api/impersonate', { method: 'DELETE' }); } catch { /* still exit */ }
    clearViewAs();
    window.close();
    setTimeout(() => window.location.replace('/'), 200);
  }

  // A View as tab ends by itself after an hour, and names itself in the tab title.
  useEffect(() => {
    const v = readViewAs();
    if (!v) return;
    const t = setTimeout(() => { clearViewAs(); window.location.replace('/'); }, Math.max(0, v.expiresAt - Date.now()));
    return () => clearTimeout(t);
  }, []);
  useEffect(() => {
    if (authUser?.isImpersonating) document.title = `View as ${authUser.fullName} · GWU Dashboard`;
  }, [authUser?.isImpersonating, authUser?.fullName]);

  // ===== Welfare (NYP wire) tab =====
  type WelfareRow = {
    label: string; capRate: number; creditRate: number; mapped: boolean;
    remittanceFile: string | null; creditFile: string | null;
    amountColumn?: string | null; rawRows?: number;
    amount: number | null; enrolled: number | null; capFee: number | null;
    creditAmount: number | null; creditCount: number | null;
    creditFees: number | null; nypWire: number | null;
  };
  type WelfareResp = {
    month: string; monthPrefix: string; creditMonth?: string;
    rateSet?: 'current' | 'legacy'; rateChangeMonth?: string;
    rows: WelfareRow[];
    totals: Record<string, number>;
    unmapped: string[];
  };
  // ===== Welfare access =====
  // Welfare is admin-only unless an admin grants a time-boxed window.
  type WelfareAccess = {
    allowed: boolean;
    reason: 'admin' | 'granted' | 'denied';
    expiresAt?: string;
    msRemaining?: number;
    grantedBy?: string;
  };
  type GrantRow = {
    email: string; grantedBy: string; grantedAt: string; expiresAt: string;
    days: number; revokedAt?: string; revokedBy?: string;
    active: boolean; msRemaining: number;
  };
  const [welfareAccess, setWelfareAccess] = useState<WelfareAccess | null>(null);
  const [grants, setGrants] = useState<GrantRow[] | null>(null);
  // Ticks every 30s so the countdown stays live without re-fetching.
  const [nowTick, setNowTick] = useState(() => Date.now());
  const [grantEmail, setGrantEmail] = useState('');
  const [grantDays, setGrantDays] = useState(1);
  const [grantBusy, setGrantBusy] = useState(false);
  const [grantError, setGrantError] = useState<string | null>(null);

  async function loadWelfareAccess() {
    try {
      const res = await fetch('/api/access-grants', { cache: 'no-store' });
      if (!res.ok) return;
      const data = await res.json();
      setWelfareAccess(data.access || null);
      setGrants(data.grants ?? null);
    } catch {
      // Offline or mid-deploy; the tab stays locked, which is the safe default.
    }
  }

  async function submitGrant() {
    if (!grantEmail || grantBusy) return;
    setGrantBusy(true);
    setGrantError(null);
    try {
      const res = await fetch('/api/access-grants', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: grantEmail.trim(), days: grantDays }),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body.error || `Failed (${res.status})`);
      setGrantEmail('');
      await loadWelfareAccess();
    } catch (e: any) {
      setGrantError(e.message || 'Could not grant access');
    } finally {
      setGrantBusy(false);
    }
  }

  async function revokeGrant(email: string) {
    setGrantBusy(true);
    setGrantError(null);
    try {
      const res = await fetch(`/api/access-grants?email=${encodeURIComponent(email)}`,
                              { method: 'DELETE' });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body.error || `Failed (${res.status})`);
      await loadWelfareAccess();
    } catch (e: any) {
      setGrantError(e.message || 'Could not revoke access');
    } finally {
      setGrantBusy(false);
    }
  }

  // "2d 4h", "3h 12m", "7m". Blank once it has run out.
  function formatRemaining(ms: number): string {
    if (!Number.isFinite(ms) || ms <= 0) return 'expired';
    const mins = Math.floor(ms / 60000);
    const d = Math.floor(mins / 1440);
    const h = Math.floor((mins % 1440) / 60);
    const m = mins % 60;
    if (d > 0) return `${d}d ${h}h`;
    if (h > 0) return `${h}h ${m}m`;
    return `${m}m`;
  }

  // Recomputed against nowTick so it counts down between fetches.
  const welfareMsLeft = (() => {
    if (!welfareAccess?.expiresAt) return 0;
    return Date.parse(welfareAccess.expiresAt) - nowTick;
  })();
  const welfareUnlocked = Boolean(
    welfareAccess?.allowed &&
    (welfareAccess.reason === 'admin' || welfareMsLeft > 0)
  );

  const [welfareMonth, setWelfareMonth] = useState<string>('');
  const [welfareData, setWelfareData] = useState<WelfareResp | null>(null);
  const [welfareLoading, setWelfareLoading] = useState(false);
  const [welfareError, setWelfareError] = useState<string | null>(null);

  // The table starts from June 2026; earlier months have no file set.
  const welfareMonthOptions: string[] = (() => {
    const out: string[] = [];
    const start = new Date(2026, 5, 1);           // June 2026
    const now = new Date();
    const end = new Date(now.getFullYear(), now.getMonth(), 1);
    for (let d = new Date(end); d >= start; d.setMonth(d.getMonth() - 1)) {
      out.push(`${MONTH_NAMES[d.getMonth()]} ${d.getFullYear()}`);
    }
    return out;
  })();

  async function loadWelfare(month: string) {
    if (!month) return;
    const url = `/api/welfare?month=${encodeURIComponent(month)}`;
    const cached = sessionGet(url);
    if (cached) setWelfareData(cached); // shown at once; refreshed below
    setWelfareLoading(!cached);
    setWelfareError(null);
    try {
      const res = await fetch(url);
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || `Failed (${res.status})`);
      setWelfareData(data);
      sessionPut(url, data);
    } catch (e: any) {
      setWelfareError(e.message || 'Failed to load');
      setWelfareData(null);
    } finally {
      setWelfareLoading(false);
    }
  }

  useEffect(() => {
    if (activeTab !== 'welfare') return;
    const m = welfareMonth || welfareMonthOptions[0] || '';
    if (!welfareMonth && m) setWelfareMonth(m);
    if (m) loadWelfare(m);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeTab, welfareMonth]);

  // Build the workbook client-side; the table is small and this avoids a round trip.
  function downloadWelfareExcel() {
    if (!welfareData) return;
    const header = ['Remittance', 'Remittance Amount', 'Enrolled', 'GIG Cap Fee',
                    'Credit Amount', 'Credit Count', 'Credit Fees', 'NYP Wire'];
    const body = welfareData.rows.map(r => ([
      r.label,
      r.mapped ? r.amount : '', r.mapped ? r.enrolled : '', r.mapped ? r.capFee : '',
      r.mapped ? r.creditAmount : '', r.mapped ? r.creditCount : '',
      r.mapped ? r.creditFees : '', r.mapped ? r.nypWire : '',
    ]));
    const t = welfareData.totals;
    body.push(['TOTAL', t.amount, t.enrolled, t.capFee, t.creditAmount, t.creditCount, t.creditFees, t.nypWire]);

    const aoa: any[][] = [
      [`Wire Payments to NY Practice - ${welfareData.month}`],
      [`Remittances: ${welfareData.month}   |   Credits: ${welfareData.creditMonth || ''}`], [],
      ['Remittances: files Included in All Records for this month.'],
      [`Credits: PRIOR month (${welfareData.creditMonth || 'previous month'}), any Include status, .pdf/.zip excluded.`],
      ['Remittance Amount sums every row. Enrolled counts every member row (no de-duplication).'],
      ['Cap Fee = Enrolled x fee rate. Credit Fees = Credit Count x fee rate (raw rows).'],
      ['NYP Wire = Remittance Amount - GIG Cap Fee - Credit Amount + Credit Fees.'],
      // Rates as actually applied to this month's rows (cap fee / credit fee).
      [`Rates applied: ${welfareData.rows.map(r => r.capRate === r.creditRate
        ? `${r.label} ${r.capRate}` : `${r.label} ${r.capRate} / ${r.creditRate}`).join(', ')}.`],
      ['Hartford = rows of Corechoice T3 whose Group is HARTFORD FUNDING, LTD.'],
      [], header, ...body,
      // Exactly which file each row was read from, so a wrong file is visible.
      [], ['Files used'],
      ...welfareData.rows.filter(r => r.mapped).map(r => [
        r.label,
        `Remittance: ${r.remittanceFile || 'none found'}` +
          ((r as any).ambiguous?.length ? `  (WARNING: ${(r as any).ambiguous.length} included files share this label: ${(r as any).ambiguous.join(', ')})` : '') +
          (r.creditFile ? `   |   Credits: ${r.creditFile}` : ''),
      ]),
    ];
    const ws = XLSX.utils.aoa_to_sheet(aoa);
    ws['!cols'] = [{ wch: 26 }, { wch: 18 }, { wch: 11 }, { wch: 14 },
                   { wch: 15 }, { wch: 13 }, { wch: 13 }, { wch: 16 }];
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, 'NYP Wire');
    XLSX.writeFile(wb, `NYP Wire ${welfareData.month}.xlsx`);
  }

  const [consultantActiveReportSheet, setConsultantActiveReportSheet] = useState<string>('');
  const [consultantActiveDirectorySheet, setConsultantActiveDirectorySheet] = useState<string>('');
  const [showNewMonthDialog, setShowNewMonthDialog] = useState(false);

  // ===== Email consultants (Consultant Report > Monthly) =====
  type EmailLogEntry = {
    at: string; by: string; consultant: string; to: string[]; cc: string[];
    test: boolean; ok: boolean; messageId?: string; error?: string;
  };
  type EmailInfo = {
    month: string; from: string; cc: string; testTo?: string;
    recipients: Record<string, { to: string[]; placeholder: boolean }>;
    log: EmailLogEntry[]; logError?: string;
  };
  const [emailDlgOpen, setEmailDlgOpen] = useState(false);
  const [emailInfo, setEmailInfo] = useState<EmailInfo | null>(null);
  const [emailInfoError, setEmailInfoError] = useState('');
  const [emailSelected, setEmailSelected] = useState<Set<string>>(new Set());
  const [emailRowStatus, setEmailRowStatus] = useState<Record<string, { state: 'sending' | 'sent' | 'failed'; msg?: string }>>({});
  const [emailBusy, setEmailBusy] = useState(false);
  const [newMonthDraft, setNewMonthDraft] = useState<{ monthIdx: number; year: number }>({
    monthIdx: new Date().getMonth(),
    year: new Date().getFullYear(),
  });

  // Billing tab state
  // Rich sheet data with formatting - used by Billing tab.
  // Field names are short to keep the JSON payload small.
  type BillingCell = {
    v: string;
    bg?: string; fg?: string;
    b?: boolean; i?: boolean;
    a?: 'left' | 'center' | 'right';
    bl?: string; br?: string; bt?: string; bb?: string;
    rs?: number; cs?: number;
    hidden?: boolean;
  };
  type BillingSheet = { name: string; cells: BillingCell[][]; columnWidths: number[] };
  type BillingReport = {
    sourceFile: string | null;
    filename?: string;
    approvedKey: string | null;
    lastModified: string | null;
    sheets: BillingSheet[];
    message?: string;
  };
  type BillingUpdate = {
    id: string;
    name: string;
    comments: string;
    date: string;
    filename: string | null;
    s3Key: string | null;
    size: number | null;
  };
  const [updates, setUpdates] = useState<BillingUpdate[]>([]);
  const [updatesLoading, setUpdatesLoading] = useState(false);
  const [updatesError, setUpdatesError] = useState<string | null>(null);
  const [uploadFile, setUploadFile] = useState<File | null>(null);
  const [uploadName, setUploadName] = useState('');
  const [uploadComments, setUploadComments] = useState('');
  const [uploading, setUploading] = useState(false);
  const [uploadError, setUploadError] = useState<string | null>(null);

  // ==================== BILLING TAB STATE ====================
  // Report state - rich Excel data with formatting
  // 
  const [billingReport, setBillingReport] = useState<BillingReport | null>(null);
  // Which month billingReport belongs to, so a tab choice waits for the right month.
  const [billingReportFor, setBillingReportFor] = useState<string>('');
  const [billingLoading, setBillingLoading] = useState(false);
  const [billingError, setBillingError] = useState<string | null>(null);
  const [billingActiveSheet, setBillingActiveSheet] = useState<string>('');

  // Approval passcode modal
  const [approvalError, setApprovalError] = useState<string | null>(null);
  // Which billing action is in flight: the S3 key being approved, '__reset__'
  // for Reset to Default, or null when idle. A plain boolean made every row's
  // Approve button say "Approving..." at once.
  const [approvalPending, setApprovalPending] = useState<string | null>(null);
  const approvalSubmitting = approvalPending !== null;

  // === Per-month billing state ===
  const [billingSelectedMonth, setBillingSelectedMonth] = useState<string>(() => {
    // Default to current month
    const d = new Date();
    const monthNames = ['January','February','March','April','May','June',
                        'July','August','September','October','November','December'];
    return `${monthNames[d.getMonth()]} ${d.getFullYear()}`;
  });
  // Month-selector state (fixed 12 months per year with a year navigator).
  // The dropdown intentionally lists all months regardless of what's in S3.
  const [billingSelectedMonthIdx, setBillingSelectedMonthIdx] = useState<number>(new Date().getMonth());
  const [billingSelectedYear, setBillingSelectedYear] = useState<number>(new Date().getFullYear());

  // Source-file upload modal state (CardConnect + Refresh)
  const [showBillingUploadModal, setShowBillingUploadModal] = useState(false);
  const [billingCardConnectFile, setBillingCardConnectFile] = useState<File | null>(null);
  const [billingRefreshFile, setBillingRefreshFile] = useState<File | null>(null);
  const [billingSourcesUploading, setBillingSourcesUploading] = useState(false);
  const [billingSourcesError, setBillingSourcesError] = useState<string | null>(null);
  // Report generation (invokes the reconcile-billing Lambda)
  const [billingGenerating, setBillingGenerating] = useState(false);
  const [billingGenerateError, setBillingGenerateError] = useState<string | null>(null);
  const [billingGenerateResult, setBillingGenerateResult] = useState<string | null>(null);

  // Load the All Info files listing. Extracted from useEffect so we can refresh
  // it after new files are uploaded via the upload modal.
  function loadAllFilesData() {
    setLoading(true);
    setError(null);
    fetch('/api/files')
      .then((res) => {
        if (!res.ok) throw new Error(`API returned ${res.status}`);
        return res.json();
      })
      .then((data: FileRow[]) => {
        // .pdf and .zip live on the Unclassified Files page, not All Records.
        const records = data.filter((f) => !isExcludedByExtension(f.filename));
        setGrouped(groupFiles(records));
        setAllFilesRaw(data);
        setTotalFiles(records.length);
        setLoading(false);
      })
      .catch((e: any) => {
        setError(e.message || 'Failed to load files');
        setLoading(false);
      });
  }

  // Catch a session that expires mid-use. Any API call answering 401 means the
  // token is gone or expired, so send the browser to sign in rather than
  // leaving a dashboard full of failed requests on screen.
  useEffect(() => {
    const original = window.fetch;
    let refreshing: Promise<boolean> | null = null;

    // Renew once, sharing the attempt across concurrent 401s so a page issuing
    // several requests does not fire several refreshes.
    const tryRefresh = (): Promise<boolean> => {
      if (!refreshing) {
        refreshing = original('/api/auth/refresh', { method: 'POST' })
          .then(r => r.ok)
          .catch(() => false)
          .finally(() => { setTimeout(() => { refreshing = null; }, 1000); });
      }
      return refreshing;
    };

    window.fetch = async (...args: Parameters<typeof fetch>) => {
      const res = await original(...args);
      const url = typeof args[0] === 'string' ? args[0] : (args[0] as Request)?.url || '';
      const isApi = url.includes('/api/') && !url.includes('/api/auth/');

      if (res.status === 401 && isApi) {
        // The 60-minute id token has expired. Trade the 7-day refresh token for
        // a new one and retry, so the user is not sent back to Google.
        const ok = await tryRefresh();
        if (ok) return original(...args);
        window.location.href = '/api/auth/login';
      }
      return res;
    };
    return () => { window.fetch = original; };
  }, []);

  // Notice new deployments. The dashboard is left open for hours, so without
  // this a user can keep working against stale JavaScript after a release.
  useEffect(() => {
    let loadedBuild: string | null = null;
    let stopped = false;

    const check = async () => {
      try {
        const res = await fetch('/api/version', { cache: 'no-store' });
        if (!res.ok) return;
        const { buildId } = await res.json();
        if (!buildId) return;
        if (loadedBuild === null) { loadedBuild = buildId; return; }
        if (buildId !== loadedBuild && !stopped) setUpdateAvailable(true);
      } catch {
        // Offline or mid-deploy. Try again on the next tick.
      }
    };

    check();
    const timer = setInterval(check, 60_000);
    // Catch it immediately when someone returns to the tab.
    const onFocus = () => check();
    window.addEventListener('focus', onFocus);
    return () => { stopped = true; clearInterval(timer); window.removeEventListener('focus', onFocus); };
  }, []);

  // Keeps the countdown moving, and re-checks the grant every 5 minutes so a
  // revoke takes effect without a reload.
  useEffect(() => {
    const tick = setInterval(() => setNowTick(Date.now()), 30_000);
    const recheck = setInterval(() => { loadWelfareAccess(); }, 300_000);
    return () => { clearInterval(tick); clearInterval(recheck); };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    setMounted(true);
    loadAllFilesData();
    // Who am I. Do NOT assume proxy.ts already handled this: when the page is
    // served from the CDN as static HTML, proxy never ran for this request.
    // A 401 here therefore means "signed out but still looking at the shell",
    // and the only correct response is to send the browser to sign in.
    // On a 401 here the id token has expired, which after an hour or two of
    // idling is the normal case. Try the 7-day refresh token BEFORE giving up:
    // the fetch interceptor deliberately skips /api/auth/ URLs, so without this
    // an expired token on page load sent the user to sign in again even though
    // a perfectly good refresh token was sitting in the cookie.
    (async () => {
      let res = await fetch('/api/auth/me');
      if (res.status === 401) {
        const refreshed = await fetch('/api/auth/refresh', { method: 'POST' })
          .then(r => r.ok)
          .catch(() => false);
        if (refreshed) res = await fetch('/api/auth/me');
      }
      if (res.ok) {
        const d = await res.json().catch(() => null);
        if (d?.authenticated) {
          setAuthUser(d);
          setAuthChecked(true);
          loadWelfareAccess();
          if (d.isAdmin || d.isPlatformAdmin) loadUsers();
          return;
        }
      }
      window.location.href = '/api/auth/login';
    })();
  }, []);

  // ==================== INCLUSION MANIFESTS ====================
  // GET manifests/{YYYY-MM}.json for one calendar month and cache the key set.
  async function loadManifest(mfMonth: string) {
    try {
      const res = await fetch(`/api/manifest?month=${encodeURIComponent(mfMonth)}`);
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Failed to load manifest');
      setIncludedByMonth((prev) => ({
        ...prev,
        [mfMonth]: new Set<string>(data.included || []),
      }));
    } catch (e: any) {
      setIncludeError(e.message || 'Failed to load inclusion manifest');
      // Cache an empty set so the UI renders "not included" instead of hanging.
      setIncludedByMonth((prev) => ({ ...prev, [mfMonth]: prev[mfMonth] || new Set<string>() }));
    } finally {
      setManifestMonthsLoaded((prev) => new Set(prev).add(mfMonth));
    }
  }

  // Fetch every manifest month we don't already have, in parallel.
  async function loadManifestsFor(mfMonths: string[]) {
    const missing = mfMonths.filter((m) => m && !manifestMonthsLoaded.has(m));
    if (missing.length === 0) return;
    await Promise.all(Array.from(new Set(missing)).map((m) => loadManifest(m)));
  }

  function isIncluded(mfMonth: string, key: string): boolean {
    return includedByMonth[mfMonth]?.has(key) ?? false;
  }

  // Toggle one file's inclusion. Optimistic update, rolled back on failure.
  async function toggleIncluded(mfMonth: string, key: string, next: boolean) {
    if (includeSaving[key]) return;
    setIncludeSaving((prev) => ({ ...prev, [key]: true }));
    setIncludeError('');

    setIncludedByMonth((prev) => {
      const set = new Set(prev[mfMonth] || []);
      if (next) set.add(key);
      else set.delete(key);
      return { ...prev, [mfMonth]: set };
    });

    try {
      const res = await fetch('/api/manifest', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ month: mfMonth, key, included: next }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Failed to update manifest');
      // Trust the server's post-write view over the optimistic one.
      setIncludedByMonth((prev) => ({
        ...prev,
        [mfMonth]: new Set<string>(data.included || []),
      }));
      // Master numbers are derived from the manifest, so force a refetch.
      setMasterData(null);
      setMasterSummary(null);
    } catch (e: any) {
      setIncludeError(e.message || 'Failed to update manifest');
      setIncludedByMonth((prev) => {
        const set = new Set(prev[mfMonth] || []);
        if (next) set.delete(key);
        else set.add(key);
        return { ...prev, [mfMonth]: set };
      });
    } finally {
      setIncludeSaving((prev) => {
        const copy = { ...prev };
        delete copy[key];
        return copy;
      });
    }
  }

  // Include or exclude every file in one month block in one go. Sequential so a
  // burst of toggles can't interleave writes to the same manifest object
  // (the route is last-write-wins, which would otherwise drop keys).
  async function setIncludedBulk(mfMonth: string, keys: string[], next: boolean) {
    setIncludeError('');
    for (const key of keys) {
      if (isIncluded(mfMonth, key) === next) continue;
      await toggleIncluded(mfMonth, key, next);
    }
  }

  // Latest real (non-test) successful send per consultant for the open month.
  function lastEmailSent(name: string): EmailLogEntry | null {
    const hits = (emailInfo?.log || []).filter(e => e.ok && !e.test && e.consultant === name);
    return hits.length ? hits[hits.length - 1] : null;
  }

  async function openEmailDialog() {
    if (!consultantSelectedMonth) return;
    setEmailDlgOpen(true);
    setEmailInfo(null);
    setEmailInfoError('');
    setEmailRowStatus({});
    try {
      const qs = new URLSearchParams({ month: consultantSelectedMonth });
      emailConsultantNames.forEach(n => qs.append('name', n));
      const res = await fetch(`/api/consultant/email?${qs.toString()}`);
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body.error || `Could not load email details (${res.status})`);
      const info = body as EmailInfo;
      setEmailInfo(info);
      // Tick everyone who has not been emailed for this month yet.
      const sent = new Set(info.log.filter(e => e.ok && !e.test).map(e => e.consultant));
      setEmailSelected(new Set(emailConsultantNames.filter(n => !sent.has(n))));
    } catch (e: any) {
      setEmailInfoError(e.message || 'Could not load email details');
    }
  }

  // Sends one consultant at a time so each row shows its own result and a long
  // list never runs into the server's request time limit.
  async function sendConsultantEmails(names: string[], test: boolean) {
    if (!consultantSelectedMonth || names.length === 0) return;
    setEmailBusy(true);
    const newLog: EmailLogEntry[] = [];
    for (const name of names) {
      setEmailRowStatus(prev => ({ ...prev, [name]: { state: 'sending' } }));
      try {
        const res = await fetch('/api/consultant/email', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ month: consultantSelectedMonth, consultant: name, test }),
        });
        const body = await res.json().catch(() => ({}));
        if (body && body.at) newLog.push(body as EmailLogEntry);
        if (!res.ok || !body.ok) throw new Error(body.error || `Send failed (${res.status})`);
        setEmailRowStatus(prev => ({ ...prev, [name]: { state: 'sent', msg: test ? `Test sent to ${body.to.join(', ')}` : `Sent to ${body.to.join(', ')}` } }));
      } catch (e: any) {
        setEmailRowStatus(prev => ({ ...prev, [name]: { state: 'failed', msg: e.message || 'Send failed' } }));
      }
    }
    setEmailInfo(prev => prev ? { ...prev, log: [...prev.log, ...newLog] } : prev);
    if (!test) {
      setEmailSelected(prev => {
        const next = new Set(prev);
        newLog.filter(e => e.ok).forEach(e => next.delete(e.consultant));
        return next;
      });
    }
    setEmailBusy(false);
  }

  // Per-consultant download. The route pulls the month's report from S3, strips
  // every sheet except that consultant's tab, and streams it back, so the
  // original formatting is preserved. Shared tabs (Unassigned, New/Dropped
  // Companies, Summary, Notes) stay in the full workbook only.
  async function downloadConsultantSheet(consultant: string) {
    if (!consultantSelectedMonth) return;
    setConsultantDownloading(true);
    try {
      const url = `/api/consultant/download-sheet?month=${encodeURIComponent(consultantSelectedMonth)}`
                + `&consultant=${encodeURIComponent(consultant)}`;
      const res = await fetch(url);
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        throw new Error(body.error || `Download failed (${res.status})`);
      }
      const blob = await res.blob();
      const objUrl = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = objUrl;
      a.download = `${consultant} Report ${consultantSelectedMonth}.xlsx`.replace(/[\\/:*?"<>|]/g, '-');
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(objUrl);
    } catch (e: any) {
      setConsultantOpError(e.message || 'Download failed');
    } finally {
      setConsultantDownloading(false);
    }
  }

  // Same as downloadConsultantSheet, for a month the assistant names (which may
  // not be the month selected on the page).
  async function assistantConsultantSheet(month: string, consultant: string) {
    try {
      const res = await fetch(`/api/consultant/download-sheet?month=${encodeURIComponent(month)}&consultant=${encodeURIComponent(consultant)}`);
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        throw new Error(body.error || `Download failed (${res.status})`);
      }
      const blob = await res.blob();
      const objUrl = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = objUrl;
      a.download = `${consultant} Report ${month}.xlsx`.replace(/[\\/:*?"<>|]/g, '-');
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(objUrl);
    } catch (e: any) {
      setConsultantOpError(e.message || 'Download failed');
    }
  }

  async function handleDownload(fileKey: string, filename: string) {    try {
      const res = await fetch(`/api/download?key=${encodeURIComponent(fileKey)}`);
      if (!res.ok) {
        const errBody = await res.json().catch(() => ({}));
        throw new Error(errBody.error || `Download failed: ${res.status}`);
      }
      const data: { url: string; filename: string } = await res.json();
      const a = document.createElement('a');
      a.href = data.url;
      a.download = data.filename || filename;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
    } catch (e: any) {
      alert(`Download failed: ${e.message || 'Unknown error'}`);
    }
  }

  async function loadFileContent(file: FileRow) {
    setSelectedFile(file);
    setFileContent(null);
    setContentError(null);
    setContentLoading(true);
    try {
      const res = await fetch(`/api/file-content?key=${encodeURIComponent(file.key)}`);
      if (!res.ok) {
        const errBody = await res.json().catch(() => ({}));
        throw new Error(errBody.error || `API returned ${res.status}`);
      }
      const data: FileContent = await res.json();
      setFileContent(data);
    } catch (e: any) {
      setContentError(e.message || 'Failed to load file');
    } finally {
      setContentLoading(false);
    }
  }

  useEffect(() => {
    if (!searchQuery) return;
    setSearching(true);
    setSearchError(null);
    fetch(`/api/search?q=${encodeURIComponent(searchQuery)}`)
      .then((res) => {
        if (!res.ok) throw new Error(`Search failed: ${res.status}`);
        return res.json();
      })
      .then((data: SearchResponse) => {
        setSearchResults(data);
        setSearching(false);
      })
      .catch((e: any) => {
        setSearchError(e.message || 'Search failed');
        setSearching(false);
      });
  }, [searchQuery]);

  // Triggered by clicking Search button or pressing Enter in All Info search input
  function triggerAllInfoSearch() {
    const q = searchInput.trim();
    if (q.length < 2) {
      setSearchQuery('');
      setSearchResults(null);
      setSearchError(null);
      return;
    }
    setSearchQuery(q);
  }

  // The full member list is no longer loaded in the browser. The Consultant
  // tab used to fetch it, but nothing on that tab displays it; the Master tab
  // uses the summary and server-side pages. masterData stays null.

  // Filter master rows by name and/or file (from the SEARCH bar)
  function filterMasterRows<T extends { normalizedName: string; file: string }>(rows: T[]): T[] {
    const q = masterSearch.trim().toLowerCase();
    if (!q) return rows;
    const normalizedQuery = q.replace(/[^a-z0-9]/g, '');
    return rows.filter(r => {
      const nameMatches = normalizedQuery.length > 0 && r.normalizedName.includes(normalizedQuery);
      const fileMatches = r.file.toLowerCase().includes(q);
      return nameMatches || fileMatches;
    });
  }

  // Apply the column filters (from the FILTER panel) to a row
  function applyColumnFilters<T extends MemberRecord>(row: T, isTerminatedTable: boolean, isNewTable: boolean): boolean {
    const f = appliedFilters;

    if (f.group && !row.group.toLowerCase().includes(f.group.toLowerCase())) return false;
    if (f.planName && !row.planName.toLowerCase().includes(f.planName.toLowerCase())) return false;
    if (f.anthemId && !row.anthemId.toLowerCase().includes(f.anthemId.toLowerCase())) return false;

    // Payment: parse cell value ($1,234.56 -> 1234.56)
    if (f.payment.lt || f.payment.gt || f.payment.eq) {
      const raw = String(row.payment).replace(/[$,]/g, '');
      const num = parseFloat(raw);
      if (isNaN(num)) return false;
      if (f.payment.eq) {
        const target = parseFloat(f.payment.eq);
        if (!isNaN(target) && num !== target) return false;
      } else {
        if (f.payment.lt) {
          const ub = parseFloat(f.payment.lt);
          if (!isNaN(ub) && num >= ub) return false;
        }
        if (f.payment.gt) {
          const lb = parseFloat(f.payment.gt);
          if (!isNaN(lb) && num <= lb) return false;
        }
      }
    }

    if (f.city && !row.city.toLowerCase().includes(f.city.toLowerCase())) return false;
    if (f.state && row.state !== f.state) return false;
    if (f.address1 && !row.address1.toLowerCase().includes(f.address1.toLowerCase())) return false;
    if (f.address2 && !row.address2.toLowerCase().includes(f.address2.toLowerCase())) return false;
    if (f.email && !row.email.toLowerCase().includes(f.email.toLowerCase())) return false;
    if (f.phone) {
      // Strip non-digits from both
      const phoneDigits = String(row.phone).replace(/[^0-9]/g, '');
      const filterDigits = f.phone.replace(/[^0-9]/g, '');
      if (filterDigits && !phoneDigits.includes(filterDigits)) return false;
    }
    if (f.file && row.file !== f.file) return false;
    if (f.sourceSystem && row.sourceSystem !== f.sourceSystem) return false;
    if (f.coverageTier && !row.coverageTier.toLowerCase().includes(f.coverageTier.toLowerCase())) return false;

    // Date filters only apply to relevant tables
    if (isTerminatedTable && f.terminationDate) {
      // Row date is MM/DD/YYYY; filter input is YYYY-MM-DD
      const rowDate = String((row as any).terminationDate || '').trim();
      const filterDate = ymdToMdy(f.terminationDate);
      if (rowDate !== filterDate) return false;
    }
    if (isNewTable && f.effectiveDate) {
      const rowDate = String((row as any).effectiveDate || '').trim();
      const filterDate = ymdToMdy(f.effectiveDate);
      if (rowDate !== filterDate) return false;
    }

    return true;
  }

  // Convert YYYY-MM-DD (date input format) to MM/DD/YYYY (data format)
  function ymdToMdy(ymd: string): string {
    if (!ymd) return '';
    const [y, m, d] = ymd.split('-');
    if (!y || !m || !d) return ymd;
    return `${m}/${d}/${y}`;
  }

  // Apply both search and filters to a row set
  function fullyFilter<T extends MemberRecord & { normalizedName: string; file: string }>(
    rows: T[],
    isTerminatedTable = false,
    isNewTable = false,
  ): T[] {
    const afterSearch = filterMasterRows(rows);
    return afterSearch.filter(r => applyColumnFilters(r, isTerminatedTable, isNewTable));
  }

  // ==================== SORT LOGIC ====================
  // Column type map: how to compare values in each column when sorting.
  type SortableType = 'numeric' | 'date' | 'text';
  const COLUMN_TYPES: Record<string, SortableType> = {
    memberName: 'text',
    group: 'text',
    planName: 'text',
    anthemId: 'text',       // treated as text (localeCompare with numeric option handles digit runs)
    payment: 'numeric',
    city: 'text',
    state: 'text',
    address1: 'text',
    address2: 'text',
    email: 'text',
    phone: 'text',          // formats vary, keep text
    file: 'text',
    sourceSystem: 'text',
    coverageTier: 'text',
    terminationDate: 'date',
    effectiveDate: 'date',
    consultant: 'text',     // used on Consultant Report tab
  };

  // Parse MM/DD/YYYY string into a comparable timestamp. Returns NaN if unparseable.
  function parseMdyToTimestamp(s: string): number {
    const parts = String(s).trim().split('/');
    if (parts.length !== 3) return NaN;
    const m = parseInt(parts[0], 10);
    const d = parseInt(parts[1], 10);
    const y = parseInt(parts[2], 10);
    if (!m || !d || !y) return NaN;
    return new Date(y, m - 1, d).getTime();
  }

  // Return true if the value counts as "missing" (should sort to bottom in both directions).
  function isMissingSortValue(v: any): boolean {
    return v === undefined || v === null || v === '' || v === '-';
  }

  function sortRows<T extends Record<string, any>>(rows: T[], sortState: SortState): T[] {
    if (!sortState) return rows;
    const { column, direction } = sortState;
    const type = COLUMN_TYPES[column] || 'text';
    const sign = direction === 'asc' ? 1 : -1;

    return [...rows].sort((a, b) => {
      const av = a[column];
      const bv = b[column];
      const aMissing = isMissingSortValue(av);
      const bMissing = isMissingSortValue(bv);
      if (aMissing && bMissing) return 0;
      if (aMissing) return 1;    // missing always at bottom
      if (bMissing) return -1;

      if (type === 'numeric') {
        const anum = parseFloat(String(av).replace(/[$,]/g, ''));
        const bnum = parseFloat(String(bv).replace(/[$,]/g, ''));
        if (isNaN(anum) && isNaN(bnum)) return 0;
        if (isNaN(anum)) return 1;
        if (isNaN(bnum)) return -1;
        return sign * (anum - bnum);
      }

      if (type === 'date') {
        const at = parseMdyToTimestamp(String(av));
        const bt = parseMdyToTimestamp(String(bv));
        if (isNaN(at) && isNaN(bt)) return 0;
        if (isNaN(at)) return 1;
        if (isNaN(bt)) return -1;
        return sign * (at - bt);
      }

      // text: case-insensitive with natural-number handling (so "abc10" > "abc2")
      return sign * String(av).localeCompare(String(bv), undefined, { numeric: true, sensitivity: 'base' });
    });
  }

  // Click handler: cycles unsorted -> default-direction -> reverse-direction -> unsorted.
  // Also briefly flips a "sorting" flag so the table shows a spinner for visual feedback,
  // since the actual sort finishes in milliseconds and would otherwise feel instantaneous with no signal.
  function toggleSort(
    column: string,
    current: SortState,
    setSortState: (s: SortState) => void,
    setSortingFlag: (b: boolean) => void,
  ) {
    const type = COLUMN_TYPES[column] || 'text';
    // Numeric and date columns default to descending (big/newest first). Text defaults to ascending (A-Z).
    const defaultDir: 'asc' | 'desc' = (type === 'numeric' || type === 'date') ? 'desc' : 'asc';

    // Show spinner IMMEDIATELY (synchronous state update triggers a render before sort runs).
    setSortingFlag(true);

    // Defer the sort itself to the next tick so React commits the spinner-visible render first.
    // Without this, React might batch both state updates and skip the intermediate "sorting" frame.
    setTimeout(() => {
      if (!current || current.column !== column) {
        setSortState({ column, direction: defaultDir });
      } else if (current.direction === defaultDir) {
        setSortState({ column, direction: defaultDir === 'asc' ? 'desc' : 'asc' });
      } else {
        setSortState(null);
      }
      // Hide spinner shortly after the sort is applied
      setTimeout(() => setSortingFlag(false), 250);
    }, 0);
  }

  // Small arrow indicator shown next to header text
  function SortArrow({ column, sortState }: { column: string; sortState: SortState }) {
    if (!sortState || sortState.column !== column) {
      return <span className="sort-arrow-empty">↕</span>;
    }
    return <span className="sort-arrow-active">{sortState.direction === 'asc' ? '↑' : '↓'}</span>;
  }

  // Count how many filters are active
  function countActiveFilters(f: FilterState): number {
    let count = 0;
    if (f.group) count++;
    if (f.planName) count++;
    if (f.anthemId) count++;
    if (f.payment.lt || f.payment.gt || f.payment.eq) count++;
    if (f.city) count++;
    if (f.state) count++;
    if (f.address1) count++;
    if (f.address2) count++;
    if (f.email) count++;
    if (f.phone) count++;
    if (f.file) count++;
    if (f.sourceSystem) count++;
    if (f.coverageTier) count++;
    if (f.terminationDate) count++;
    if (f.effectiveDate) count++;
    return count;
  }

  const activeFilterCount = countActiveFilters(appliedFilters);
  // True once a Search has applied a member name, group or any Additional Search field.
  const masterIsFiltered = !!masterSearch || activeFilterCount > 0;
  const additionalFilterCount = countActiveFilters({ ...appliedFilters, group: '' });

  // Extract unique File and Source System values from master data
  function uniqueValues(data: MasterData | null, key: 'file' | 'sourceSystem'): string[] {
    if (!data) return [];
    const set = new Set<string>();
    for (const r of data.activeMembers) if (r[key]) set.add(r[key]);
    for (const r of data.terminatedMembers) if (r[key]) set.add(r[key]);
    for (const r of data.newMembers) if (r[key]) set.add(r[key]);
    return Array.from(set).sort();
  }
  const fileOptions = masterSummary ? masterSummary.fileOptions : uniqueValues(masterData, 'file');
  const sourceSystemOptions = masterSummary ? masterSummary.sourceSystemOptions : uniqueValues(masterData, 'sourceSystem');

  // US states
  const US_STATES = ['AL', 'AK', 'AZ', 'AR', 'CA', 'CO', 'CT', 'DE', 'DC', 'FL', 'GA', 'HI', 'ID', 'IL', 'IN', 'IA', 'KS', 'KY', 'LA', 'ME', 'MD', 'MA', 'MI', 'MN', 'MS', 'MO', 'MT', 'NE', 'NV', 'NH', 'NJ', 'NM', 'NY', 'NC', 'ND', 'OH', 'OK', 'OR', 'PA', 'RI', 'SC', 'SD', 'TN', 'TX', 'UT', 'VT', 'VA', 'WA', 'WV', 'WI', 'WY'];

  // Triggered by clicking Master search button or pressing Enter
  function triggerMasterSearch() {
    // One Search button runs everything: member name, group, and every
    // Additional Search field. Filled boxes are combined with AND; empty
    // boxes are ignored, so a single filled box searches on that alone.
    setMasterSearch(masterSearchInput.trim());
    setAppliedFilters(draftFilters);
  }

  function clearAllFilters() {
    setMasterSearchInput('');
    setMasterSearch('');
    setDraftFilters(emptyFilter);
    setAppliedFilters(emptyFilter);
  }

  // ==================== CONSULTANT TAB HELPERS ====================
  function triggerConsultantSearch() {
    setConsultantSearch(consultantSearchInput.trim());
  }

  function applyConsultantFilters() {
    setAppliedConsultantFilters(draftConsultantFilters);
    setConsultantFilterOpen(false);
  }

  function clearAllConsultantFilters() {
    setDraftConsultantFilters(emptyConsultantFilter);
    setAppliedConsultantFilters(emptyConsultantFilter);
  }

  function openConsultantFilterDrawer() {
    setDraftConsultantFilters(appliedConsultantFilters);
    setConsultantFilterOpen(true);
  }

  // ==================== NEW CONSULTANT TAB (Lambda) ====================
  const MONTH_NAMES_LONG = ['January','February','March','April','May','June',
                            'July','August','September','October','November','December'];

  // Fetch the list of months that have a generated report/directory in S3.
  // Called on tab open and after generate finishes so the selector stays fresh.
  async function fetchConsultantMonths() {
    setConsultantMonthsLoading(true);
    try {
      const res = await fetch('/api/consultant/months');
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Failed to load months');
      const months: ConsultantMonth[] = data.months || [];
      setConsultantMonthsList(months);
      // If nothing is selected yet and we have months, pick the newest
      if (!consultantSelectedMonth && months.length > 0) {
        setConsultantSelectedMonth(months[0].label);
      }
      return months;
    } catch (e: any) {
      setConsultantOpError(e.message || 'Failed to load months');
      return [];
    } finally {
      setConsultantMonthsLoading(false);
    }
  }

  // Fetch the generated report + directory for the given month.
  async function fetchConsultantReport(month: string) {
    if (!month) return;
    const url = `/api/consultant/report?month=${encodeURIComponent(month)}`;
    const cached = sessionGet(url);
    const showSheets = (data: any) => {
      // Default active sheet to first sheet of each viewer
      if (data.report?.sheets?.length > 0) setConsultantActiveReportSheet(data.report.sheets[0].name);
      if (data.directory?.sheets?.length > 0) setConsultantActiveDirectorySheet(data.directory.sheets[0].name);
    };
    if (cached) { setConsultantReportView(cached); showSheets(cached); } // shown at once; refreshed below
    setConsultantReportLoading(!cached);
    try {
      const res = await fetch(url);
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Failed to load report');
      setConsultantReportView(data);
      sessionPut(url, data);
      if (!cached) showSheets(data); // keep the sheet the user is on if they already saw it
    } catch (e: any) {
      setConsultantOpError(e.message || 'Failed to load report');
      setConsultantReportView(null);
    } finally {
      setConsultantReportLoading(false);
    }
  }

  // Invoke the Lambda for the selected month. Auto-derives prev_month.
  // Triggered only by the explicit Generate Report button now.
  async function handleConsultantGenerate() {
    if (!consultantSelectedMonth) return;
    setConsultantGenerating(true);
    setConsultantOpError('');
    try {
      const res = await fetch('/api/consultant/generate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ curr_month: consultantSelectedMonth }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Report generation failed');
      // Refresh months + report
      await fetchConsultantMonths();
      await fetchConsultantReport(consultantSelectedMonth);
    } catch (e: any) {
      setConsultantOpError(e.message || 'Report generation failed');
    } finally {
      setConsultantGenerating(false);
    }
  }

  // Create a new month entry from the "Add month" dialog.
  function confirmNewMonth() {
    const label = `${MONTH_NAMES_LONG[newMonthDraft.monthIdx]} ${newMonthDraft.year}`;
    setConsultantSelectedMonth(label);
    setShowNewMonthDialog(false);
    // A brand-new month has no manifest and no report until files are included.
    setConsultantReportView(null);
  }

  function countActiveConsultantFilters(f: ConsultantFilterState): number {
    let c = 0;
    if (f.consultant) c++;
    if (f.group) c++;
    return c;
  }

  function filterConsultantRows(rows: ConsultantRow[]): ConsultantRow[] {
    const f = appliedConsultantFilters;
    const q = consultantSearch.trim().toLowerCase();
    const normalizedQ = q.replace(/[^a-z0-9]/g, '');

    return rows.filter(r => {
      // Search: matches consultant OR group (normalized substring)
      if (normalizedQ.length > 0) {
        const matchesConsultant = r.normalizedConsultant.includes(normalizedQ);
        const matchesGroup = r.normalizedGroup.includes(normalizedQ);
        if (!matchesConsultant && !matchesGroup) return false;
      }
      // Consultant filter: exact match
      if (f.consultant && r.consultant !== f.consultant) return false;
      // Group filter: contains
      if (f.group && !r.group.toLowerCase().includes(f.group.toLowerCase())) return false;
      return true;
    });
  }

  const activeConsultantFilterCount = countActiveConsultantFilters(appliedConsultantFilters);

  // ==================== BILLING TAB DATA + UPLOAD ====================
  // Manual refetch trigger for the Billing tab. Bumped after a successful
  // approval so the sheet viewer reloads with the newly-approved file.
  const [billingRefetchTick, setBillingRefetchTick] = useState(0);

  useEffect(() => {
    if (activeTab !== 'billing') return;
    if (!billingSelectedMonth) return;
    // Load the chat updates for the selected month
    loadUpdates();
    const billingUrl = `/api/billing/report-file?month=${encodeURIComponent(billingSelectedMonth)}`;
    const cachedBilling: BillingReport | undefined = sessionGet(billingUrl);
    if (cachedBilling) {
      // Shown at once; refreshed below.
      setBillingReport(cachedBilling);
      setBillingReportFor(billingSelectedMonth);
      // Keep the current tab if it exists. Uses the latest value (not a copy
      // from when this load started), so a newer choice is never undone.
      const names = (cachedBilling.sheets || []).map(sh => sh.name);
      if (names.length) setBillingActiveSheet(prev => (names.includes(prev) ? prev : names[0]));
    }
    setBillingLoading(!cachedBilling);
    setBillingError(null);
    fetch(billingUrl)
      .then(res => {
        if (!res.ok) throw new Error(`Load failed: ${res.status}`);
        return res.json();
      })
      .then((data: BillingReport) => {
        setBillingReport(data);
        setBillingReportFor(billingSelectedMonth);
        sessionPut(billingUrl, data);
        // Default to the first sheet only if the current one no longer exists
        // (latest value, so a newer choice is never undone).
        const names = (data.sheets || []).map(sh => sh.name);
        if (names.length) setBillingActiveSheet(prev => (names.includes(prev) ? prev : names[0]));
        setBillingLoading(false);
      })
      .catch((e: any) => {
        setBillingError(e.message || 'Failed to load report');
        setBillingLoading(false);
      });
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeTab, billingRefetchTick, billingSelectedMonth]);

  // Load the list of billing months on tab activation
  useEffect(() => {
    // Keep the "Month Year" label string in sync with the two selectors
    const label = `${MONTH_NAMES_LONG[billingSelectedMonthIdx]} ${billingSelectedYear}`;
    setBillingSelectedMonth(label);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [billingSelectedMonthIdx, billingSelectedYear]);

  // Assistant asked for the Welfare Excel: save it once that month's figures load.
  useEffect(() => {
    if (!pendingWelfareDownload || welfareLoading || welfareData?.month !== pendingWelfareDownload) return;
    downloadWelfareExcel();
    setPendingWelfareDownload(null);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pendingWelfareDownload, welfareData, welfareLoading]);

  // Assistant asked for a sheet: pick the best match once the report is loaded.
  // Exact name first, then a name containing the words asked for (ignoring
  // case, spaces and underscores), so "underpaid" finds "Q3_Underpaid".
  useEffect(() => {
    if (!assistantSheet) return;
    const norm = (x: string) => x.toLowerCase().replace(/[\s_\-]+/g, '');
    const pick = (names: string[]) => {
      const want = norm(assistantSheet.sheet);
      return names.find(n => n === assistantSheet.sheet) || names.find(n => norm(n) === want) || names.find(n => norm(n).includes(want));
    };
    if (assistantSheet.page === 'billing') {
      // Wait for the requested month's report (not the one shown before the switch).
      const month = assistantSheet.month || billingSelectedMonth;
      if (billingLoading || billingReportFor !== month || !billingReport?.sheets?.length) return;
      const hit = pick(billingReport.sheets.map(sh => sh.name));
      if (hit) setBillingActiveSheet(hit);
      setAssistantSheet(null);
    } else if (assistantSheet.page === 'consultant' || assistantSheet.page === 'consultant-directory') {
      const wb = assistantSheet.page === 'consultant' ? consultantReportView?.report : consultantReportView?.directory;
      const month = assistantSheet.month || consultantSelectedMonth;
      if (consultantReportLoading || consultantReportView?.month !== month || !wb?.sheets?.length) return;
      const hit = pick(wb.sheets.map((sh: any) => sh.name));
      if (hit) {
        if (assistantSheet.page === 'consultant') setConsultantActiveReportSheet(hit);
        else setConsultantActiveDirectorySheet(hit);
      }
      setAssistantSheet(null);
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [assistantSheet, billingReport, billingReportFor, billingLoading, billingSelectedMonth, consultantReportView, consultantReportLoading, consultantSelectedMonth]);

  // Load consultant tab data whenever the tab is activated or the month changes.
  useEffect(() => {
    if (activeTab !== 'consultant' && activeTab !== 'consultant-directory') return;
    // Always refresh the list of months when the tab becomes active
    fetchConsultantMonths();
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeTab]);

  useEffect(() => {
    if (activeTab !== 'consultant' && activeTab !== 'consultant-directory') return;
    if (!consultantSelectedMonth) return;
    // Refresh the manifest for this month even if it was cached from All Info,
    // so the Generate button reflects edits made since the files were listed.
    const mfMonth = labelToManifestMonth(consultantSelectedMonth);
    if (mfMonth) loadManifest(mfMonth);
    fetchConsultantReport(consultantSelectedMonth);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeTab, consultantSelectedMonth]);

  // ==================== APPROVAL FLOW ====================
  // Clear the approved override so the month falls back to the report our
  // reconciliation Lambda generated. Admin only, same as approving.
  async function resetBillingToDefault() {
    if (!billingSelectedMonth || approvalSubmitting) return;
    setApprovalPending('__reset__');
    setApprovalError(null);
    try {
      const res = await fetch(
        `/api/billing/approve?month=${encodeURIComponent(billingSelectedMonth)}`,
        { method: 'DELETE' }
      );
      const body = await res.json().catch(() => ({}));
      if (!res.ok) {
        setApprovalError(body.error || `Reset failed (${res.status})`);
        return;
      }
      setBillingReport(null);
      setBillingRefetchTick(t => t + 1);
    } catch (err: any) {
      setApprovalError(err.message || 'Network error');
    } finally {
      setApprovalPending(null);
    }
  }

  // One click, no passcode. Identity is the control now: /api/billing/approve
  // calls requireAdmin(), so only a signed-in admin can succeed regardless of
  // what the UI shows.
  async function approveFile(key: string) {
    if (!key || approvalSubmitting) return;
    setApprovalPending(key);
    setApprovalError(null);
    try {
      const res = await fetch('/api/billing/approve', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ key, month: billingSelectedMonth }),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) {
        setApprovalError(body.error || `Approval failed (${res.status})`);
        return;
      }
      // Force the sheet viewer to reload with the newly approved file.
      setBillingReport(null);
      setBillingRefetchTick(t => t + 1);
    } catch (err: any) {
      setApprovalError(err.message || 'Network error');
    } finally {
      setApprovalPending(null);
    }
  }

  // Invoke the reconcile-billing Lambda for the selected month, then refresh the
  // view so the newly written report is picked up by /api/billing/report-file.
  async function generateBillingReport(): Promise<boolean> {
    if (!billingSelectedMonth) return false;
    setBillingGenerating(true);
    setBillingGenerateError(null);
    setBillingGenerateResult(null);
    try {
      const res = await fetch('/api/billing/generate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ month: billingSelectedMonth }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || `Generate failed (${res.status})`);
      // The Lambda logs its own enrollment counts; surface them when present.
      const bits: string[] = [];
      if (typeof data.enrollments === 'number') bits.push(`${data.enrollments} enrollments`);
      if (typeof data.matched === 'number') bits.push(`${data.matched} matched`);
      if (typeof data.missing === 'number') bits.push(`${data.missing} missing`);
      setBillingGenerateResult(
        bits.length ? `Report generated: ${bits.join(', ')}` : 'Report generated.'
      );
      setBillingRefetchTick(t => t + 1);
      return true;
    } catch (e: any) {
      setBillingGenerateError(e.message || 'Failed to generate report');
      return false;
    } finally {
      setBillingGenerating(false);
    }
  }

  async function submitBillingSourcesUpload() {
    setBillingSourcesError(null);
    if (!billingCardConnectFile || !billingRefreshFile) {
      setBillingSourcesError('Both CardConnect and Refresh files are required');
      return;
    }
    setBillingSourcesUploading(true);
    try {
      const fd = new FormData();
      fd.append('month', billingSelectedMonth);
      fd.append('cardconnect', billingCardConnectFile);
      fd.append('refresh',     billingRefreshFile);
      const res = await fetch('/api/billing/upload-sources', { method: 'POST', body: fd });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || `Upload failed (${res.status})`);
      // Success - clear form + refresh billing view so the new sources are visible
      setBillingCardConnectFile(null);
      setBillingRefreshFile(null);
      setShowBillingUploadModal(false);
      setBillingRefetchTick(t => t + 1);
      // Uploading sources on its own produces no report, so run the
      // reconciliation straight away. Any failure here is reported separately
      // from the upload, which has already succeeded.
      await generateBillingReport();
    } catch (e: any) {
      setBillingSourcesError(e.message || 'Upload failed');
    } finally {
      setBillingSourcesUploading(false);
    }
  }

  function loadUpdates() {
    if (!billingSelectedMonth) return;
    setUpdatesLoading(true);
    setUpdatesError(null);
    fetch(`/api/billing/updates?month=${encodeURIComponent(billingSelectedMonth)}`)
      .then(res => {
        if (!res.ok) throw new Error(`Updates API failed: ${res.status}`);
        return res.json();
      })
      .then((data: { updates: BillingUpdate[] }) => {
        setUpdates(data.updates || []);
        setUpdatesLoading(false);
      })
      .catch((e: any) => {
        setUpdatesError(e.message || 'Failed to load updates');
        setUpdatesLoading(false);
      });
  }

  async function submitUpdate(e: React.FormEvent) {
    e.preventDefault();
    setUploadError(null);
    const name = uploadName.trim();
    const comments = uploadComments.trim();
    if (!name || !comments) {
      setUploadError('Name and comments are required');
      return;
    }
    setUploading(true);
    try {
      const fd = new FormData();
      fd.append('month', billingSelectedMonth);
      fd.append('name', name);
      fd.append('comments', comments);
      if (uploadFile) fd.append('file', uploadFile);
      const res = await fetch('/api/billing/updates', { method: 'POST', body: fd });
      if (!res.ok) {
        const errBody = await res.json().catch(() => ({}));
        throw new Error(errBody.error || `Upload failed: ${res.status}`);
      }
      // Success - reset form and reload updates list
      setUploadName('');
      setUploadComments('');
      setUploadFile(null);
      // Reset the file input DOM element too so the filename display clears
      const fileInput = document.getElementById('billing-upload-file') as HTMLInputElement | null;
      if (fileInput) fileInput.value = '';
      loadUpdates();
    } catch (e: any) {
      setUploadError(e.message || 'Upload failed');
    } finally {
      setUploading(false);
    }
  }

  function formatUpdateDate(iso: string): string {
    if (!iso) return '';
    try {
      const d = new Date(iso);
      return d.toLocaleDateString('en-US', { year: 'numeric', month: 'short', day: 'numeric' })
        + ', ' + d.toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit' });
    } catch {
      return iso;
    }
  }

  function formatFileSize(bytes: number | null): string {
    if (bytes === null || bytes === undefined) return '';
    if (bytes < 1024) return `${bytes} B`;
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
    return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
  }

  async function downloadUpdateFile(u: BillingUpdate) {
    if (!u.s3Key) return;
    try {
      const res = await fetch(`/api/download?key=${encodeURIComponent(u.s3Key)}`);
      if (!res.ok) {
        const errBody = await res.json().catch(() => ({}));
        throw new Error(errBody.error || `Download failed: ${res.status}`);
      }
      const data: { url: string; filename: string } = await res.json();
      const a = document.createElement('a');
      a.href = data.url;
      a.download = u.filename || data.filename || 'download';
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
    } catch (e: any) {
      alert(`Download failed: ${e.message || 'Unknown error'}`);
    }
  }

  // System-first grouping for the All Info browse view. Recomputes only when
  // the flat file list changes.
  const systemGrouped = useMemo(() => groupFilesBySystem(allFilesRaw.filter((f) => !isExcludedByExtension(f.filename))), [allFilesRaw]);

  // Order sources by canonical carrier priority so the layout is predictable
  // regardless of upload order. Unknown carriers fall to the end alphabetically.
  const SYSTEM_ORDER = ['refresh', 'northstead', 'gig', 'tpa', 'deltadental', 'decisely', 'enrollconfidently'];
  const sortedSystemNames = Object.keys(systemGrouped).sort((a, b) => {
    const aIdx = SYSTEM_ORDER.indexOf(a);
    const bIdx = SYSTEM_ORDER.indexOf(b);
    if (aIdx === -1 && bIdx === -1) return a.localeCompare(b);
    if (aIdx === -1) return 1;
    if (bIdx === -1) return -1;
    return aIdx - bIdx;
  });

  // Sort a system's months newest-first, keeping 'unknown-' entries at the end.
  function sortedMonthKeysForSystem(sysName: string): string[] {
    return Object.keys(systemGrouped[sysName].months).sort((a, b) => {
      const aUnknown = a.startsWith('unknown-');
      const bUnknown = b.startsWith('unknown-');
      if (aUnknown && !bUnknown) return 1;
      if (!aUnknown && bUnknown) return -1;
      return b.localeCompare(a);
    });
  }

  // Month-first ordering used by the All Info browse view. Newest month first.
  // Consultant tab names for the download dropdown, taken from the generated
  // report itself. Per-consultant tabs are the ones prefixed with the person
  // emoji; everything else (Summary, Unassigned, New/Dropped Companies, the
  // comparison tabs, Notes) is shared and only ships in the full workbook.
  //
  // Every "FNA - <name>" tab collapses into a single "FNA" entry: downloading it
  // yields one workbook holding all of those sheets under their original names.
  const consultantTabNames: string[] = (() => {
    const raw = (consultantReportView?.report?.sheets || [])
      .map((sh: any) => String(sh?.name || ''))
      .filter((n: string) => n.includes('\u{1F464}'))
      .map((n: string) => n.replace(/\u{1F464}/gu, '').trim())
      .filter(Boolean);
    const out: string[] = [];
    let fnaAdded = false;
    for (const n of raw) {
      if (/^FNA\s*-\s*\S/i.test(n)) {
        if (!fnaAdded) { out.push('FNA'); fnaAdded = true; }
      } else {
        out.push(n);
      }
    }
    return out.sort((a, b) => a.localeCompare(b));
  })();

  // Email list: every consultant tab on its own (each FNA team separately, so
  // each team gets only its own tab), minus GWU, which is never emailed.
  const emailConsultantNames: string[] = (consultantReportView?.report?.sheets || [])
    .map((sh: any) => String(sh?.name || ''))
    .filter((n: string) => n.includes('\u{1F464}'))
    .map((n: string) => n.replace(/\u{1F464}/gu, '').trim())
    .filter((n: string) => n && n.toLowerCase().replace(/[^a-z0-9]/g, '') !== 'gwu')
    .sort((a: string, b: string) => a.localeCompare(b));

  const sortedMonthKeys = Object.keys(grouped).sort((a, b) => b.localeCompare(a));

  // Load the inclusion manifest for every month block currently on screen.
  // Derived from the block's year/month (not recomputed per filename) so the
  // toggle always writes to the same month the file is displayed under.
  useEffect(() => {
    if (sortedMonthKeys.length === 0) return;
    const mfMonths = sortedMonthKeys.map((mKey) =>
      manifestMonthKey(grouped[mKey].year, grouped[mKey].month)
    );
    loadManifestsFor(mfMonths);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [grouped]);

  // Define column lists for each master section
  const activeColumns: [keyof ActiveRow, string][] = [
    ['memberName', 'Member Name'],
    ['group', 'Group'],
    ['planName', 'Plan Name'],
    ['anthemId', 'Anthem ID'],
    ['payment', 'Payment'],
    ['city', 'City'],
    ['state', 'State'],
    ['address1', 'Address 1'],
    ['address2', 'Address 2'],
    ['email', 'Email'],
    ['phone', 'Phone'],
    ['file', 'File'],
    ['sourceSystem', 'Source System'],
    ['coverageTier', 'Coverage Tier'],
  ];
  const terminatedColumns: [keyof TerminatedRow, string][] = [
    ['memberName', 'Member Name'],
    ['group', 'Group'],
    ['planName', 'Plan Name'],
    ['anthemId', 'Anthem ID'],
    ['payment', 'Payment'],
    ['city', 'City'],
    ['state', 'State'],
    ['address1', 'Address 1'],
    ['address2', 'Address 2'],
    ['email', 'Email'],
    ['phone', 'Phone'],
    ['terminationDate', 'Termination Date'],
    ['file', 'File'],
    ['sourceSystem', 'Source System'],
    ['coverageTier', 'Coverage Tier'],
  ];
  const newColumns: [keyof NewRow, string][] = [
    ['memberName', 'Member Name'],
    ['group', 'Group'],
    ['planName', 'Plan Name'],
    ['anthemId', 'Anthem ID'],
    ['payment', 'Payment'],
    ['city', 'City'],
    ['state', 'State'],
    ['address1', 'Address 1'],
    ['address2', 'Address 2'],
    ['email', 'Email'],
    ['phone', 'Phone'],
    ['effectiveDate', 'Effective Date'],
    ['file', 'File'],
    ['sourceSystem', 'Source System'],
    ['coverageTier', 'Coverage Tier'],
  ];

  function renderMasterTableCells<T extends MemberRecord>(row: T, columns: [keyof T, string][]): React.ReactNode {
    return columns.map(([key]) => {
      const val = String(row[key] ?? '-');
      if (key === 'memberName') return <td key={String(key)} className="cell-name">{val}</td>;
      if (key === 'group') return <td key={String(key)} className="cell-group">{val}</td>;
      if (key === 'planName') return <td key={String(key)} className="cell-plan">{val}</td>;
      if (key === 'payment') return <td key={String(key)} className="cell-amount">{val}</td>;
      if (key === 'file') return <td key={String(key)}><span className="cell-pill">{val}</span></td>;
      if (key === 'sourceSystem') return <td key={String(key)}><span className="cell-pill cell-pill-alt">{val}</span></td>;
      return <td key={String(key)}>{val}</td>;
    });
  }

  // ==================== ACTIVE MEMBERS + CONSULTANT COLUMN (top table on Consultant tab) ====================
  // Same 14 columns as activeColumns, plus a leading "Consultant" column derived from the group lookup.
  const activeWithConsultantColumns: [string, string][] = [
    ['consultant', 'Consultant'],
    ['memberName', 'Member Name'],
    ['group', 'Group'],
    ['planName', 'Plan Name'],
    ['anthemId', 'Anthem ID'],
    ['payment', 'Payment'],
    ['city', 'City'],
    ['state', 'State'],
    ['address1', 'Address 1'],
    ['address2', 'Address 2'],
    ['email', 'Email'],
    ['phone', 'Phone'],
    ['file', 'File'],
    ['sourceSystem', 'Source System'],
    ['coverageTier', 'Coverage Tier'],
  ];

  function renderActiveWithConsultantCells(row: ActiveRow): React.ReactNode {
    return activeWithConsultantColumns.map(([key]) => {
      if (key === 'consultant') {
        const c = getConsultantForGroup(row.group);
        return (
          <td key="consultant" className="cell-consultant-lookup">
            {c === '-' ? <span className="cell-consultant-empty">-</span> : <span className="cell-pill cell-pill-alt">{c}</span>}
          </td>
        );
      }
      const val = String((row as any)[key] ?? '-');
      if (key === 'memberName') return <td key={key} className="cell-name">{val}</td>;
      if (key === 'group') return <td key={key} className="cell-group">{val}</td>;
      if (key === 'planName') return <td key={key} className="cell-plan">{val}</td>;
      if (key === 'payment') return <td key={key} className="cell-amount">{val}</td>;
      if (key === 'file') return <td key={key}><span className="cell-pill">{val}</span></td>;
      if (key === 'sourceSystem') return <td key={key}><span className="cell-pill cell-pill-alt">{val}</span></td>;
      return <td key={key}>{val}</td>;
    });
  }

  // Filter for the top table on Consultant tab. Uses the consultant tab's own search + filters.
  function filteredActiveWithConsultant(rows: ActiveRow[]): ActiveRow[] {
    const f = appliedConsultantFilters;
    const q = consultantSearch.trim().toLowerCase();
    const normalizedQ = q.replace(/[^a-z0-9]/g, '');

    return rows.filter(r => {
      // Search: match consultant (from lookup), group, or member name
      if (normalizedQ.length > 0) {
        const consultantForRow = getConsultantForGroup(r.group);
        const matchesConsultant = consultantForRow !== '-' && normalizeGroupName(consultantForRow).includes(normalizedQ);
        const matchesGroup = r.normalizedGroup.includes(normalizedQ);
        const matchesMember = r.normalizedName.includes(normalizedQ);
        if (!matchesConsultant && !matchesGroup && !matchesMember) return false;
      }
      // Consultant filter: exact match against lookup value
      if (f.consultant) {
        const consultantForRow = getConsultantForGroup(r.group);
        if (consultantForRow !== f.consultant) return false;
      }
      // Group filter: contains
      if (f.group && !r.group.toLowerCase().includes(f.group.toLowerCase())) return false;
      return true;
    });
  }

  // Download both tables (top: Active Members with Consultant, bottom: Consultant/Group pairs)
  // as a single .xlsx with two sheets. Uses whatever the current filters + search yield.
  function downloadConsultantExcel() {
    if (!masterData) {
      alert('Master data still loading. Please wait a moment and try again.');
      return;
    }
    try {
      const wb = XLSX.utils.book_new();

      // Sheet 1: Active Members with Consultant
      const activeHeaders = activeWithConsultantColumns.map(c => c[1]);
      const activeRowsArr = filteredActiveWithConsultant(masterData.activeMembers).map(row =>
        activeWithConsultantColumns.map(([key]) => {
          if (key === 'consultant') return getConsultantForGroup(row.group);
          return String((row as any)[key] ?? '');
        })
      );
      const ws1 = XLSX.utils.aoa_to_sheet([activeHeaders, ...activeRowsArr]);
      XLSX.utils.book_append_sheet(wb, ws1, 'Active Members');

      // Sheet 2: Consultant/Group pairs
      const pairHeaders = ['Consultant', 'Group'];
      const pairRows = filterConsultantRows(CONSULTANT_ROWS).map(r => [r.consultant, r.group]);
      const ws2 = XLSX.utils.aoa_to_sheet([pairHeaders, ...pairRows]);
      XLSX.utils.book_append_sheet(wb, ws2, 'Consultant Groups');

      const today = new Date().toISOString().slice(0, 10);
      XLSX.writeFile(wb, `consultant-report-${today}.xlsx`);
    } catch (e: any) {
      alert(`Excel export failed: ${e.message || 'Unknown error'}`);
    }
  }

  // ========== Upload modal handlers ==========
  function openUploadModal() {
    // Reset state each time so a re-open starts fresh
    setUploadRowFiles({});
    setUploadRowStatus({});
    setUploadModalOpen(true);
  }
  function closeUploadModal() {
    // If any row completed a successful upload, refresh downstream data:
    // - All Info tab (list of files in S3)
    // - Master Dashboard (identity + missing-files derived from those files)
    // Setting masterData to null causes the master useEffect to refetch next time
    // that tab is visited.
    const uploadedAny = Object.values(uploadRowStatus).some(s => s && s.kind === 'success');
    setUploadModalOpen(false);
    if (uploadedAny) {
      loadAllFilesData();
      setMasterData(null);
      setMasterSummary(null);
    }
  }
  function handleRowFileChange(label: string, file: File | null) {
    setUploadRowFiles(prev => ({ ...prev, [label]: file }));
    // Reset status when a new file is picked
    setUploadRowStatus(prev => ({ ...prev, [label]: { kind: 'idle' } }));
  }
  function extractExt(name: string): string {
    const i = name.lastIndexOf('.');
    return i >= 0 ? name.slice(i).toLowerCase() : '.xlsx';
  }
  async function doUpload(label: string, overrideKey?: string) {
    const file = uploadRowFiles[label];
    if (!file) return;
    setUploadRowStatus(prev => ({ ...prev, [label]: { kind: 'uploading' } }));
    try {
      const fd = new FormData();
      fd.append('file', file);
      fd.append('canonicalLabel', label);
      fd.append('month', String(uploadMonth));
      fd.append('year', String(uploadYear));
      // Always send override=true - the frontend has already shown the existing
      // files (client-side check), so a 409 from the backend would be redundant.
      // When overrideKey is provided, the backend deletes that specific file after
      // upload. When it's omitted, the new file is added without deleting anything.
      fd.append('override', 'true');
      if (overrideKey) fd.append('overrideKey', overrideKey);
      const res = await fetch('/api/master/upload', { method: 'POST', body: fd });
      const body = await res.json();
      if (!res.ok) {
        setUploadRowStatus(prev => ({ ...prev, [label]: { kind: 'error', message: body.error || 'Upload failed' } }));
        return;
      }
      setUploadRowStatus(prev => ({ ...prev, [label]: { kind: 'success', renamedTo: body.renamedTo, overridden: !!overrideKey } }));
    } catch (err: any) {
      setUploadRowStatus(prev => ({ ...prev, [label]: { kind: 'error', message: err.message || 'Network error' } }));
    }
  }
  function handleRowOverrideOne(label: string, overrideKey: string) {
    doUpload(label, overrideKey);
  }
  function handleRowAddNew(label: string) {
    doUpload(label, undefined);
  }
  function formatBytes(n: number): string {
    if (n < 1024) return `${n} B`;
    if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
    return `${(n / 1024 / 1024).toFixed(1)} MB`;
  }
  // Client-side lookup of existing files that match a canonical label + month + year.
  // Uses the already-loaded All Info data instead of hitting S3, so the upload
  // modal can show existing files immediately when it opens.
  function existingFilesForRow(label: string): FileRow[] {
    if (!allFilesRaw || allFilesRaw.length === 0) return [];
    const matches: FileRow[] = [];
    for (const f of allFilesRaw) {
      // Skip files that aren't part of the analysis pipeline
      if (isExcludedByExtension(f.filename)) continue;
      const detected = detectMonthYear(f.filename);
      if (!detected) continue;
      if (detected.month !== uploadMonth || detected.year !== uploadYear) continue;
      if (classifyFile(f.filename) !== label) continue;
      matches.push(f);
    }
    matches.sort((a, b) => (b.lastModified || '').localeCompare(a.lastModified || ''));
    return matches;
  }

  // Hold everything until the session is confirmed. A signed-out visitor is
  // already being redirected by the effect above; rendering dashboard chrome in
  // the meantime is what made sign-out look like a broken page full of 401s
  // rather than a logout.
  if (!authChecked) {
    return (
      <main style={{
        minHeight: '100vh', display: 'flex', alignItems: 'center',
        justifyContent: 'center', background: 'var(--page-bg)', color: 'rgba(var(--ink), 0.5)',
        fontFamily: "'Inter', system-ui, sans-serif", fontSize: 13,
        letterSpacing: '0.14em', textTransform: 'uppercase',
      }}>
        Checking access...
      </main>
    );
  }

  return (
    <main className="dashboard-root">
      <style jsx global>{`
        @import url('https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600;700&display=swap');
        html, body { margin: 0; padding: 0; font-family: 'Inter', sans-serif; background: var(--page-bg); color: var(--text-strong); min-height: 100vh; overflow-x: hidden; }
        * { box-sizing: border-box; }

        /* ===== Colour themes. Only colours live here; layout is untouched. =====
           Light follows the reference design; dark is its parallel. The theme is
           chosen by data-theme on <html> (set before first paint in layout.tsx,
           switched by the moon/sun button in the header). */
        :root, :root[data-theme='light'] {
          color-scheme: light;
          --page-bg: #f4f6fa;
          --page-deco: none;
          --header-bg: #0f1d3a;
          --surface: #ffffff;
          --surface-elev: #ffffff;
          --navy-rgb: 255, 255, 255;
          --ink: 15, 23, 42;
          --text-k: 1.15;
          --text-strong: #0f172a;
          --card-rgb: 255, 255, 255;
          --card-k: 100;
          --on-accent: #ffffff;
          --accent-rgb: 37, 99, 235;
          --accent-text: #1d4ed8;
          --accent-a: #2563eb;
          --accent-b: #1d4ed8;
          --success-rgb: 22, 163, 74;  --success-text: #15803d; --success-solid: #16a34a;
          --danger-rgb: 220, 38, 38;   --danger-text: #b91c1c;  --danger-solid: #dc2626;
          --warn-rgb: 217, 119, 6;     --warn-text: #92400e;    --warn-solid: #d97706;
          --purple-rgb: 124, 58, 237;  --purple-text: #6d28d9;  --purple-solid: #7c3aed;
          --pink-rgb: 219, 39, 119;    --pink-text: #be185d;    --pink-solid: #db2777;
          --shadow-rgb: 15, 23, 42;
          --shadow-k: 0.3;
          --wave-opacity: 0.18;
          --grain-opacity: 0;
        }
        :root[data-theme='dark'] {
          color-scheme: dark;
          --page-bg: #0b1220;
          --page-deco: radial-gradient(ellipse at top left, rgba(37, 99, 235, 0.16), transparent 50%);
          --header-bg: #0a1428;
          --surface: #111a2e;
          --surface-elev: #131d33;
          --navy-rgb: 14, 22, 40;
          --ink: 226, 232, 240;
          --text-k: 1;
          --text-strong: #f8fafc;
          --card-rgb: 255, 255, 255;
          --card-k: 1;
          --on-accent: #ffffff;
          --accent-rgb: 96, 165, 250;
          --accent-text: #60a5fa;
          --accent-a: #3b82f6;
          --accent-b: #2563eb;
          --success-rgb: 74, 222, 128;  --success-text: #4ade80; --success-solid: #22c55e;
          --danger-rgb: 248, 113, 113;  --danger-text: #f87171;  --danger-solid: #ef4444;
          --warn-rgb: 251, 191, 36;     --warn-text: #fbbf24;    --warn-solid: #f59e0b;
          --purple-rgb: 167, 139, 250;  --purple-text: #c4b5fd;  --purple-solid: #8b5cf6;
          --pink-rgb: 244, 114, 182;    --pink-text: #f9a8d4;    --pink-solid: #ec4899;
          --shadow-rgb: 0, 0, 0;
          --shadow-k: 1;
          --wave-opacity: 1;
          --grain-opacity: 0.06;
        }
        /* The navy header keeps light text in both themes. */
        .header { --ink: 255, 255, 255; --text-k: 1; --text-strong: #ffffff; }
        /* Native dropdown lists follow the theme. */
        select option { background: var(--surface-elev); color: var(--text-strong); }

        /* Master Dashboard tables - kept in global scope so td/th descendant selectors work reliably */
        .master-table { width: 100%; border-collapse: separate; border-spacing: 0; font-size: 13px; }
        .master-table th {
          padding: 24px 30px !important;
          text-align: center;
          font-size: 12px;
          letter-spacing: 0.06em;
          text-transform: uppercase;
          color: var(--text-strong);
          font-weight: 700;
          background: rgba(var(--navy-rgb), 0.95);
          border-bottom: 2px solid rgba(var(--accent-rgb), 0.3);
          border-right: 1px dotted rgba(var(--ink), 0.1);
          position: sticky;
          top: 0;
          white-space: nowrap;
          z-index: 2;
          vertical-align: middle;
        }
        .master-table th:last-child { border-right: none; }
        :where(.master-table, .consultant-table, .billing-table, .welfare-table, .content-table, .asst-table, .roles-table, .upload-table, .grant-table) td {
          font-weight: 500; font-variant-numeric: tabular-nums;
        }
        .master-table th.col-name-header { text-align: left; }
        .master-table th.sortable-header {
          cursor: pointer;
          user-select: none;
          transition: background 0.15s ease, color 0.15s ease;
        }
        .master-table th.sortable-header:hover {
          background: rgba(var(--accent-rgb), 0.18);
          color: var(--text-strong);
        }
        .sort-arrow-empty {
          opacity: 0.28;
          margin-left: 6px;
          font-size: 11px;
          display: inline-block;
        }
        .sort-arrow-active {
          color: var(--accent-text);
          margin-left: 6px;
          font-weight: 700;
          font-size: 13px;
          display: inline-block;
        }

        /* Sort spinner overlay: shown briefly on top of the table while sorting.
           The outer .sortable-outer div is position:relative and is a sibling of the scrolling
           master-table-wrapper, so the overlay covers the visible table area regardless of
           internal scroll position. */
        .sortable-outer { position: relative; }
        .sort-spinner-overlay {
          position: absolute;
          inset: 0;
          background: rgba(var(--navy-rgb), 0.55);
          backdrop-filter: blur(2px);
          display: flex;
          flex-direction: column;
          align-items: center;
          justify-content: center;
          gap: 14px;
          z-index: 5;
          border-radius: 16px;
          pointer-events: none;
        }
        @keyframes sortSpinnerFadeIn { from { opacity: 0; } to { opacity: 1; } }
        .sort-spinner {
          width: 42px;
          height: 42px;
          border-radius: 50%;
          border: 3px solid rgba(var(--accent-rgb), 0.15);
          border-top-color: var(--accent-text);
          animation: sortSpinnerRotate 0.7s linear infinite;
        }
        @keyframes sortSpinnerRotate {
          from { transform: rotate(0deg); }
          to { transform: rotate(360deg); }
        }
        .sort-spinner-label {
          font-size: 11px;
          letter-spacing: 0.2em;
          text-transform: uppercase;
          color: rgba(var(--accent-rgb), 0.9);
          font-weight: 500;
        }
        .master-table td {
          padding: 24px 30px !important;
          color: rgba(var(--ink), calc(0.85 * var(--text-k)));
          border-bottom: 1px solid rgba(var(--ink), 0.04);
          border-right: 1px dotted rgba(var(--ink), 0.08);
          font-size: 13px;
          vertical-align: middle;
          line-height: 1.5;
          white-space: nowrap;
          text-align: center;
        }
        .master-table td:last-child { border-right: none; }
        .master-table tr:hover td { background: rgba(var(--accent-rgb), 0.05); }
        .master-table tr:last-child td { border-bottom: none; }
        .master-table td.cell-name {
          font-weight: 500;
          color: var(--text-strong);
          text-align: left;
          white-space: normal;
          word-wrap: break-word;
          min-width: 180px;
        }
        .master-table td.cell-group {
          text-align: left;
          white-space: normal;
          word-wrap: break-word;
          min-width: 200px;
          color: rgba(var(--ink), calc(0.9 * var(--text-k)));
        }
        .master-table td.cell-plan {
          text-align: left;
          white-space: normal;
          word-wrap: break-word;
          min-width: 220px;
        }
        .master-table .cell-amount {
          font-family: 'Inter', sans-serif; font-variant-numeric: tabular-nums; font-weight: 600;
          color: var(--accent-text);
          white-space: nowrap;
        }
        .master-table .cell-pill {
          display: inline-block;
          padding: 5px 16px;
          background: rgba(var(--accent-rgb), 0.15);
          border: 1px solid rgba(var(--accent-rgb), 0.25);
          border-radius: 999px;
          font-size: 11px;
          font-weight: 500;
          color: var(--accent-text);
          white-space: nowrap;
        }
        .master-table .cell-pill-alt {
          background: rgba(var(--purple-rgb), 0.12);
          border-color: rgba(var(--purple-rgb), 0.25);
          color: var(--purple-text);
        }

        /* Consultant table styles */
        .consultant-table { width: 100%; border-collapse: separate; border-spacing: 0; font-size: 14px; color: rgba(var(--ink), calc(0.9 * var(--text-k))); font-family: 'Inter', sans-serif; }
        .consultant-table thead th {
          background: rgba(var(--navy-rgb), 0.95);
          color: var(--text-strong);
          font-size: 12px;
          letter-spacing: 0.06em;
          text-transform: uppercase;
          font-weight: 700;
          text-align: left;
          padding: 18px 30px !important;
          border-bottom: 2px solid rgba(var(--accent-rgb), 0.3);
          position: sticky;
          top: 0;
          z-index: 2;
        }
        .consultant-table tbody tr {
          transition: background 0.15s ease;
        }
        .consultant-table tbody tr:hover td {
          background: rgba(var(--accent-rgb), 0.06);
        }
        .consultant-table td {
          padding: 14px 30px !important;
          vertical-align: middle;
          border-bottom: 1px dotted rgba(var(--ink), 0.06);
        }
        .consultant-table tr:last-child td { border-bottom: none; }
        .consultant-table td.cell-consultant {
          font-weight: 600;
          color: var(--text-strong);
          width: 30%;
          border-right: 1px dotted rgba(var(--ink), 0.08);
        }
        .consultant-table td.cell-c-group {
          color: rgba(var(--ink), calc(0.85 * var(--text-k)));
        }
        .consultant-table .empty-c-row {
          text-align: center;
          color: rgba(var(--ink), calc(0.4 * var(--text-k)));
          padding: 40px !important;
          font-style: italic;
        }

        /* Consultant lookup cell (in Active Members top table) */
        .master-table td.cell-consultant-lookup {
          text-align: left;
          min-width: 140px;
        }
        .cell-consultant-empty { color: rgba(var(--ink), calc(0.3 * var(--text-k))); }
        /* Sidebar sections. Global because SidebarNav is its own component,
           and styled-jsx scoped styles only reach elements of this one. */
        .rail-btn { text-align: left; padding: 11px 14px; border-radius: 10px; background: transparent; border: 1px solid transparent; color: rgba(var(--ink), calc(0.5 * var(--text-k))); font-family: 'Inter', sans-serif; font-size: 13px; font-weight: 500; cursor: pointer; transition: all 0.15s ease; }
        .rail-btn:hover { background: rgba(var(--card-rgb), calc(0.05 * var(--card-k))); color: rgba(var(--ink), calc(0.85 * var(--text-k))); }
        .rail-btn.active { background: rgba(var(--accent-rgb), 0.14); border-color: rgba(var(--accent-rgb), 0.4); color: var(--text-strong); }
        .rail-nav { flex: 1; overflow-y: auto; display: flex; flex-direction: column; gap: 4px; }
        .rail-section { display: flex; flex-direction: column; gap: 2px; }
        .rail-items { display: grid; grid-template-rows: 0fr; transition: grid-template-rows 0.18s ease; }
        .rail-items.open { grid-template-rows: 1fr; }
        .rail-items-inner { overflow: hidden; min-height: 0; display: flex; flex-direction: column; gap: 2px; }
        .rail-section-btn { display: flex; align-items: center; justify-content: space-between; padding: 10px 12px; border: none; border-radius: 8px; background: transparent; color: rgba(var(--ink), calc(0.55 * var(--text-k))); font-family: 'Inter', sans-serif; font-size: 11px; font-weight: 600; letter-spacing: 0.12em; text-transform: uppercase; cursor: pointer; }
        .rail-section-btn:hover { background: rgba(var(--card-rgb), calc(0.05 * var(--card-k))); color: rgba(var(--ink), calc(0.85 * var(--text-k))); }
        .rail-section-btn.holds-active { color: var(--text-strong); }
        .rail-chevron { font-size: 10px; transform: rotate(-90deg); transition: transform 0.15s ease; }
        .rail-chevron.open { transform: rotate(0deg); }
        .rail-sub { padding: 9px 12px 9px 22px; font-size: 13px; }
        .rail-btn { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
        .rail-btn.locked { opacity: 0.45; cursor: not-allowed; }
        .rail-btn.locked:hover { background: transparent; color: rgba(var(--ink), calc(0.5 * var(--text-k))); }
        .rail-lock { font-size: 11px; opacity: 0.8; }
        .rail-countdown { font-size: 10px; letter-spacing: 0.06em; color: var(--success-text); background: rgba(var(--success-rgb), 0.12); border-radius: 4px; padding: 2px 6px; white-space: nowrap; }
        /* Master table pager. Global because renderMasterPager builds it outside
           the main markup, where styled-jsx scoped styles do not reach. */
        .master-pager { display: flex; align-items: center; justify-content: center; gap: 8px; margin-top: 14px; flex-wrap: wrap; }
        .master-pager-btn { font-family: 'Inter', sans-serif; font-size: 12px; padding: 6px 12px; border-radius: 6px; border: 1px solid rgba(var(--accent-rgb), 0.35); background: rgba(var(--accent-rgb), 0.08); color: rgba(var(--ink), calc(0.85 * var(--text-k))); cursor: pointer; }
        .master-pager-btn:hover:not(:disabled) { background: rgba(var(--accent-rgb), 0.18); }
        .master-pager-btn:disabled { opacity: 0.35; cursor: default; }
        .master-pager-info { font-size: 12px; color: rgba(var(--ink), calc(0.6 * var(--text-k))); padding: 0 8px; }
        /* Other Apps page. Global because AppIcon is its own component. */
        .rail-section-link.active { background: rgba(var(--accent-rgb), 0.14); color: var(--text-strong); }
        .apps-heading { display: flex; align-items: center; justify-content: center; gap: 12px; margin: 4px 0 28px; font-size: 15px; color: rgba(var(--ink), calc(0.75 * var(--text-k))); }
        .apps-heading-logo { width: 32px; height: 32px; border-radius: 6px; object-fit: contain; }
        .apps-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(280px, 340px)); justify-content: center; gap: 20px; max-width: 1100px; margin: 0 auto; }
        .app-card { display: flex; flex-direction: column; gap: 12px; padding: 22px; border-radius: 14px; background: rgba(var(--card-rgb), calc(0.04 * var(--card-k))); border: 1px solid rgba(var(--accent-rgb), 0.25); text-decoration: none; color: inherit; transition: background 0.15s ease, border-color 0.15s ease, transform 0.15s ease; }
        .app-card:hover { background: rgba(var(--accent-rgb), 0.08); border-color: rgba(var(--accent-rgb), 0.55); transform: translateY(-2px); }
        .app-card-top { display: flex; align-items: center; gap: 14px; }
        .app-icon { width: 44px; height: 44px; border-radius: 10px; object-fit: contain; background: rgba(var(--ink), 0.92); padding: 4px; flex-shrink: 0; }
        .app-icon-letter { display: flex; align-items: center; justify-content: center; background: rgba(var(--accent-rgb), 0.18); color: var(--text-strong); font-family: 'Inter', sans-serif; font-size: 20px; font-weight: 700; padding: 0; }
        .app-card-name { font-family: 'Inter', sans-serif; font-size: 19px; font-weight: 700; color: var(--text-strong); }
        .app-card-desc { margin: 0; font-size: 13px; line-height: 1.6; color: rgba(var(--ink), calc(0.65 * var(--text-k))); }
        .app-card-url { margin-top: auto; font-size: 12px; color: rgba(var(--accent-rgb), 0.9); }
        /* Support pages and sidebar dots. Global: used by separate components. */
        .rail-dot { display: inline-block; width: 7px; height: 7px; border-radius: 50%; background: var(--warn-solid); margin-left: 8px; vertical-align: middle; box-shadow: 0 0 0 3px rgba(var(--warn-rgb), 0.18); }
        .rail-sub.has-dot { color: var(--text-strong); font-weight: 600; }
        .sup-top { display: flex; gap: 28px; align-items: flex-start; flex-wrap: wrap; margin-bottom: 26px; }
        .sup-cal { width: 280px; padding: 14px; border-radius: 12px; background: rgba(var(--card-rgb), calc(0.03 * var(--card-k))); border: 1px solid rgba(var(--accent-rgb), 0.2); }
        .sup-cal-head { display: flex; align-items: center; justify-content: space-between; margin-bottom: 10px; font-size: 14px; font-weight: 600; color: var(--text-strong); }
        .sup-cal-nav { background: transparent; border: none; color: rgba(var(--ink), calc(0.7 * var(--text-k))); font-size: 20px; line-height: 1; cursor: pointer; padding: 0 8px; }
        .sup-cal-nav:hover { color: var(--text-strong); }
        .sup-cal-grid { display: grid; grid-template-columns: repeat(7, 1fr); gap: 4px; }
        .sup-cal-dow { text-align: center; font-size: 10px; color: rgba(var(--ink), calc(0.4 * var(--text-k))); padding-bottom: 4px; }
        .sup-cal-day { position: relative; height: 32px; border-radius: 6px; border: 1px solid transparent; background: transparent; color: rgba(var(--ink), calc(0.25 * var(--text-k))); font-size: 12px; cursor: default; }
        .sup-cal-day.has { color: rgba(var(--ink), calc(0.85 * var(--text-k))); background: rgba(var(--accent-rgb), 0.08); cursor: pointer; }
        .sup-cal-day.has:hover { border-color: rgba(var(--accent-rgb), 0.5); }
        .sup-cal-day.sel { background: rgba(var(--accent-rgb), 0.3); border-color: rgba(var(--accent-rgb), 0.8); color: var(--text-strong); font-weight: 600; }
        .sup-cal-mark { position: absolute; bottom: 3px; left: 50%; transform: translateX(-50%); width: 5px; height: 5px; border-radius: 50%; }
        .sup-cal-mark.pending { background: var(--warn-solid); }
        .sup-cal-mark.resolved { background: var(--success-solid); }
        .sup-dayinfo { flex: 1; min-width: 240px; padding-top: 6px; }
        .sup-dayinfo-desc { font-size: 13px; line-height: 1.5; color: rgba(var(--ink), calc(0.6 * var(--text-k))); }
        .sup-dayinfo-title { font-family: 'Inter', sans-serif; font-size: 26px; font-weight: 700; color: var(--text-strong); margin: 6px 0 16px; }
        .sup-stats { display: grid; grid-template-columns: repeat(3, minmax(150px, 1fr)); gap: 14px; max-width: 720px; }
        .sup-stat { padding: 16px 18px; border-radius: 12px; background: rgba(var(--card-rgb), calc(0.04 * var(--card-k))); border: 1px solid rgba(var(--accent-rgb), 0.22); display: flex; flex-direction: column; gap: 6px; }
        .sup-stat-label { font-size: 11px; letter-spacing: 0.14em; text-transform: uppercase; color: rgba(var(--ink), calc(0.55 * var(--text-k))); font-weight: 600; }
        .sup-stat-value { font-family: 'Inter', sans-serif; font-size: 32px; font-weight: 700; color: var(--text-strong); line-height: 1.1; }
        .sup-stat-hour { font-size: 24px; }
        .sup-stat-trend { font-size: 12px; display: inline-flex; align-items: center; gap: 6px; }
        .sup-stat-trend.bad { color: var(--danger-text); }
        .sup-stat-trend.good { color: var(--success-text); }
        .sup-stat-trend.flat { color: rgba(var(--ink), calc(0.45 * var(--text-k))); }
        .sup-stat-arrow { font-size: 16px; margin-left: 10px; vertical-align: middle; font-family: Arial, sans-serif; }
        .sup-stat-arrow.bad { color: var(--danger-text); }
        .sup-stat-arrow.good { color: var(--success-text); }
        .sup-card { margin-bottom: 16px; border-radius: 12px; overflow: hidden; border: 1px solid rgba(var(--ink), 0.1); background: rgba(var(--card-rgb), calc(0.03 * var(--card-k))); }
        .sup-card.open { border-left: 4px solid var(--warn-solid); }
        .sup-card.closed { border-left: 4px solid var(--success-solid); }
        .sup-card-head { display: flex; justify-content: space-between; align-items: baseline; gap: 16px; padding: 12px 16px; font-weight: 700; font-size: 15px; color: var(--text-strong); }
        .sup-card-count { flex-shrink: 0; font-weight: 400; font-size: 13px; color: rgba(var(--ink), calc(0.55 * var(--text-k))); }
        .sup-card.open .sup-card-head { background: rgba(var(--warn-rgb), 0.14); }
        .sup-card.closed .sup-card-head { background: rgba(var(--success-rgb), 0.12); }
        .sup-card-body { padding: 14px 16px 16px; white-space: pre-wrap; font-size: 13.5px; line-height: 1.6; color: rgba(var(--ink), calc(0.82 * var(--text-k))); }
        .sup-core { display: block; font-size: 16px; line-height: 1.55; color: var(--text-strong); }
        .sup-status { display: block; margin-top: 4px; padding: 8px 10px; border-radius: 6px; }
        .sup-card.open .sup-status { background: rgba(var(--warn-rgb), 0.14); }
        .sup-card.closed .sup-status { background: rgba(var(--success-rgb), 0.12); }
        /* Monitor > AI Assistant */
        .sup-stats.aim-stats { grid-template-columns: repeat(4, minmax(140px, 1fr)); max-width: 960px; }
        .aim-filters { display: flex; gap: 10px; justify-content: center; margin: -6px 0 18px; flex-wrap: wrap; }
        .aim-search { min-width: 280px; padding: 8px 12px; border-radius: 8px; background: rgba(var(--card-rgb), calc(0.05 * var(--card-k))); border: 1px solid rgba(var(--accent-rgb), 0.35); color: var(--text-strong); font-size: 14px; }
        .aim-conv { margin: 0 auto 18px; max-width: 980px; border-radius: 12px; border: 1px solid rgba(var(--accent-rgb), 0.25); background: rgba(var(--card-rgb), calc(0.03 * var(--card-k))); overflow: hidden; }
        .aim-conv-head { display: flex; justify-content: space-between; gap: 12px; flex-wrap: wrap; padding: 12px 16px; background: rgba(var(--accent-rgb), 0.1); color: var(--text-strong); font-size: 13.5px; }
        .aim-viewas { color: var(--purple-text); font-weight: 400; }
        .aim-conv-meta { color: rgba(var(--ink), calc(0.6 * var(--text-k))); font-size: 12.5px; }
        .aim-ex { padding: 14px 16px; border-top: 1px solid rgba(var(--ink), 0.06); display: flex; flex-direction: column; gap: 8px; }
        .aim-ex-meta { font-size: 11.5px; color: rgba(var(--ink), calc(0.45 * var(--text-k))); }
        .aim-q { align-self: flex-end; max-width: 80%; padding: 9px 13px; border-radius: 12px; background: var(--accent-a); color: var(--on-accent); font-size: 13.5px; white-space: pre-wrap; overflow-wrap: anywhere; }
        .aim-a { max-width: 92%; padding: 10px 13px; border-radius: 12px; background: rgba(var(--card-rgb), calc(0.05 * var(--card-k))); border: 1px solid rgba(var(--ink), 0.08); color: rgba(var(--ink), calc(0.9 * var(--text-k))); font-size: 13.5px; line-height: 1.55; overflow-wrap: anywhere; }
        .aim-a.bad { border-color: rgba(var(--danger-rgb), 0.5); }
        .aim-err { color: var(--danger-text); font-size: 12px; }
        .aim-change { display: flex; flex-wrap: wrap; align-items: center; gap: 10px; font-size: 12.5px; color: rgba(var(--ink), calc(0.85 * var(--text-k))); padding: 8px 10px; border-radius: 8px; background: rgba(var(--warn-rgb), 0.07); border: 1px solid rgba(var(--warn-rgb), 0.3); }
        .aim-badge { font-size: 10.5px; font-weight: 700; letter-spacing: 0.08em; text-transform: uppercase; padding: 2px 8px; border-radius: 999px; }
        .aim-badge.confirmed { background: rgba(var(--success-rgb), 0.18); color: var(--success-text); }
        .aim-badge.cancelled { background: rgba(var(--ink), 0.08); color: rgba(var(--ink), calc(0.6 * var(--text-k))); }
        .aim-badge.failed { background: rgba(var(--danger-rgb), 0.18); color: var(--danger-text); }
        .aim-badge.open { background: rgba(var(--warn-rgb), 0.16); color: var(--warn-text); }
        /* PA Monitor */
        .pam-daybar { display: flex; align-items: center; justify-content: center; gap: 10px; margin: 0 0 18px; }
        .pam-dayselect { padding: 8px 12px; border-radius: 8px; background: rgba(var(--card-rgb), calc(0.05 * var(--card-k))); border: 1px solid rgba(var(--accent-rgb), 0.35); color: var(--text-strong); font-size: 14px; }
        .pam-dayselect option { background: var(--surface-elev); }
        .pam-stats { margin: 0 auto 22px; }
        .pam-table tr.pam-session td { background: rgba(var(--purple-rgb), 0.08); }
        .pam-table tr.pam-inferred td { font-style: italic; color: rgba(var(--ink), calc(0.55 * var(--text-k))); }
        .pam-table td.pam-detail { white-space: normal !important; min-width: 260px; max-width: 420px; line-height: 1.5; color: rgba(var(--ink), calc(0.75 * var(--text-k))); }
        /* Assistant. Global because AssistantPanel is its own component. */
        .asst-fab { position: fixed; right: 24px; bottom: 24px; z-index: 80; width: 56px; height: 56px; border-radius: 50%; border: 1px solid rgba(var(--accent-rgb), 0.6); background: linear-gradient(135deg, var(--accent-a), var(--purple-solid)); color: var(--on-accent); font-size: 24px; cursor: pointer; box-shadow: 0 8px 28px rgba(var(--accent-rgb), 0.45); transition: transform 0.15s ease; }
        .asst-fab:hover { transform: scale(1.06); }
        .asst-fab.with-banner { bottom: 62px; }
        .asst-panel { position: fixed; top: 0; right: 0; bottom: 0; z-index: 90; width: 400px; max-width: 100vw; display: flex; flex-direction: column; background: var(--surface-elev); border-left: 1px solid rgba(var(--accent-rgb), 0.25); box-shadow: -12px 0 40px rgba(var(--shadow-rgb), calc(0.45 * var(--shadow-k))); transform: translateX(105%); transition: transform 0.22s ease; }
        .asst-panel.open { transform: translateX(0); }
        .asst-wrap.with-banner .asst-panel { bottom: 38px; }
        .asst-head { display: flex; justify-content: space-between; align-items: flex-start; gap: 12px; padding: 18px 18px 14px; border-bottom: 1px solid rgba(var(--ink), 0.08); }
        .asst-title { font-family: 'Inter', sans-serif; font-size: 20px; font-weight: 700; color: var(--text-strong); }
        .asst-sub { font-size: 12px; color: rgba(var(--ink), calc(0.55 * var(--text-k))); margin-top: 2px; }
        .asst-close { background: transparent; border: none; color: rgba(var(--ink), calc(0.6 * var(--text-k))); font-size: 18px; cursor: pointer; padding: 2px 6px; }
        .asst-close:hover { color: var(--text-strong); }
        .asst-list { flex: 1; overflow-y: auto; padding: 16px; display: flex; flex-direction: column; gap: 12px; }
        .asst-welcome p { margin: 0 0 12px; font-size: 14px; line-height: 1.55; color: rgba(var(--ink), calc(0.8 * var(--text-k))); }
        .asst-suggest { display: flex; flex-direction: column; gap: 8px; }
        .asst-suggest button { text-align: left; padding: 9px 12px; border-radius: 10px; background: rgba(var(--accent-rgb), 0.08); border: 1px solid rgba(var(--accent-rgb), 0.25); color: rgba(var(--ink), calc(0.85 * var(--text-k))); font-size: 13px; cursor: pointer; }
        .asst-suggest button:hover { background: rgba(var(--accent-rgb), 0.16); }
        .asst-msg { display: flex; flex-direction: column; gap: 6px; }
        .asst-msg.user { align-items: flex-end; }
        .asst-msg.assistant { align-items: flex-start; }
        .asst-bubble { max-width: 88%; padding: 10px 13px; border-radius: 14px; font-size: 13.5px; line-height: 1.55; white-space: pre-wrap; overflow-wrap: anywhere; }
        .asst-msg.user .asst-bubble { background: var(--accent-a); color: var(--on-accent); border-bottom-right-radius: 4px; }
        .asst-msg.assistant .asst-bubble { background: rgba(var(--ink), 0.06); color: rgba(var(--ink), calc(0.9 * var(--text-k))); border: 1px solid rgba(var(--ink), 0.08); border-bottom-left-radius: 4px; }
        .asst-chip { font-size: 12px; color: var(--accent-text); background: rgba(var(--accent-rgb), 0.1); border: 1px solid rgba(var(--accent-rgb), 0.3); border-radius: 999px; padding: 4px 10px; }
        .asst-confirm { width: 88%; box-sizing: border-box; padding: 14px 16px; border-radius: 12px; background: rgba(var(--warn-rgb), 0.08); border: 1px solid rgba(var(--warn-rgb), 0.45); }
        .asst-confirm-label { font-size: 10.5px; letter-spacing: 0.12em; text-transform: uppercase; color: rgba(var(--warn-rgb), 0.9); font-weight: 700; margin-bottom: 6px; }
        .asst-confirm-text { font-size: 13px; line-height: 1.5; color: var(--text-strong); font-weight: 600; margin-bottom: 14px; overflow-wrap: anywhere; }
        .asst-confirm-btns { display: flex; gap: 10px; }
        .asst-yes, .asst-no { flex: 1; padding: 7px 10px; border-radius: 8px; font-size: 12.5px; cursor: pointer; }
        .asst-yes { background: var(--success-solid); border: 1px solid var(--success-solid); color: var(--on-accent); font-weight: 600; }
        .asst-no { background: transparent; border: 1px solid rgba(var(--ink), 0.25); color: rgba(var(--ink), calc(0.8 * var(--text-k))); }
        .asst-confirm-state { font-size: 12.5px; color: rgba(var(--ink), calc(0.65 * var(--text-k))); }
        .asst-confirm-state.ok { color: var(--success-text); font-weight: 600; }
        .asst-confirm-state.bad { color: var(--danger-text); }
        .asst-typing { display: inline-flex; gap: 5px; align-items: center; }
        .asst-typing span { width: 6px; height: 6px; border-radius: 50%; background: rgba(var(--ink), 0.6); animation: asst-dot 1s infinite ease-in-out; }
        .asst-typing span:nth-child(2) { animation-delay: 0.15s; }
        .asst-typing span:nth-child(3) { animation-delay: 0.3s; }
        @keyframes asst-dot { 0%, 80%, 100% { opacity: 0.25; transform: translateY(0); } 40% { opacity: 1; transform: translateY(-3px); } }
        .asst-panel.wide { width: min(880px, 92vw); }
        .asst-trace { display: flex; flex-direction: column; gap: 3px; max-width: 88%; font-size: 11px; line-height: 1.4; color: rgba(var(--ink), calc(0.45 * var(--text-k))); padding-left: 4px; overflow-wrap: anywhere; }
        .asst-trace .bad { color: var(--danger-text); }
        .asst-trace-none { font-style: italic; color: rgba(var(--warn-rgb), 0.7); }
        .asst-head-btns { display: flex; gap: 2px; }
        .asst-thinking { display: inline-flex; align-items: center; gap: 10px; color: rgba(var(--ink), calc(0.75 * var(--text-k))); }
        .asst-spinner { width: 16px; height: 16px; border-radius: 50%; border: 2px solid rgba(var(--accent-rgb), 0.25); border-top-color: var(--accent-text); border-right-color: var(--purple-solid); animation: asst-spin 0.8s linear infinite; flex-shrink: 0; }
        @keyframes asst-spin { to { transform: rotate(360deg); } }
        .asst-msg.assistant .asst-bubble { white-space: normal; }
        .asst-md p { margin: 0 0 8px; }
        .asst-md p:last-child { margin-bottom: 0; }
        .asst-md strong { color: var(--text-strong); font-weight: 700; }
        .asst-list-md { margin: 4px 0 8px; padding-left: 20px; }
        .asst-confirm-all { align-self: flex-start; padding: 7px 12px; border-radius: 8px; background: var(--success-solid); border: 1px solid var(--success-solid); color: var(--on-accent); font-size: 12.5px; font-weight: 600; cursor: pointer; }
        .asst-attach-chip + .asst-attach-chip { margin-top: 6px; }
        .asst-attach-chip { display: flex; align-items: center; justify-content: space-between; gap: 8px; margin: 0 12px; padding: 7px 10px; border-radius: 8px; background: rgba(var(--accent-rgb), 0.1); border: 1px solid rgba(var(--accent-rgb), 0.3); font-size: 12px; color: rgba(var(--ink), calc(0.85 * var(--text-k))); }
        .asst-attach-chip span { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
        .asst-attach-chip button { background: transparent; border: none; color: rgba(var(--ink), calc(0.6 * var(--text-k))); cursor: pointer; }
        .asst-input .asst-clip { padding: 0 10px; background: rgba(var(--ink), 0.06); border: 1px solid rgba(var(--accent-rgb), 0.3); font-size: 16px; }
        .asst-code { margin: 6px 0 8px; padding: 10px 12px; border-radius: 8px; background: rgba(var(--shadow-rgb), calc(0.35 * var(--shadow-k))); border: 1px solid rgba(var(--ink), 0.08); overflow-x: auto; font-size: 12px; line-height: 1.5; white-space: pre; }
        .asst-list-md li { margin: 3px 0; }
        .asst-table-wrap { overflow-x: auto; margin: 6px 0 8px; border-radius: 8px; border: 1px solid rgba(var(--accent-rgb), 0.25); }
        .asst-table { border-collapse: collapse; font-size: 12px; min-width: 100%; }
        .asst-table th { position: sticky; top: 0; background: rgba(var(--accent-rgb), 0.16); color: var(--text-strong); font-weight: 600; text-align: left; padding: 7px 10px; white-space: nowrap; }
        .asst-table td { padding: 6px 10px; border-top: 1px solid rgba(var(--ink), 0.07); color: rgba(var(--ink), calc(0.88 * var(--text-k))); white-space: nowrap; }
        .asst-table tr:nth-child(even) td { background: rgba(var(--card-rgb), calc(0.025 * var(--card-k))); }
        .asst-msg.assistant .asst-bubble:has(.asst-table) { max-width: 100%; }
        .asst-disclaimer { padding: 8px 12px 0; font-size: 11.5px; text-align: center; color: rgba(var(--ink), calc(0.55 * var(--text-k))); border-top: 1px solid rgba(var(--ink), 0.08); }
        .asst-disclaimer + .asst-input { border-top: none; }
        .asst-input { display: flex; gap: 8px; padding: 12px; border-top: 1px solid rgba(var(--ink), 0.08); }
        .asst-input textarea { flex: 1; resize: none; padding: 10px 12px; border-radius: 10px; background: rgba(var(--card-rgb), calc(0.05 * var(--card-k))); border: 1px solid rgba(var(--accent-rgb), 0.3); color: var(--text-strong); font-family: 'Inter', sans-serif; font-size: 13.5px; outline: none; }
        .asst-input textarea:focus { border-color: rgba(var(--accent-rgb), 0.7); }
        .asst-input button { padding: 0 16px; border-radius: 10px; background: var(--accent-a); border: none; color: var(--on-accent); font-weight: 600; cursor: pointer; }
        .asst-input button:disabled { opacity: 0.4; cursor: default; }
      `}</style>

      <style jsx>{`
        .dashboard-root {
          position: relative;
          min-height: 100vh;
          /* Clears the fixed header, which no longer occupies layout space. */
          padding-top: 74px;
          background: var(--page-deco), var(--page-bg);
          overflow: hidden;
        }
        .grain {
          position: fixed; inset: 0; pointer-events: none; opacity: var(--grain-opacity); mix-blend-mode: overlay; z-index: 1;
          background-image: url("data:image/svg+xml,%3Csvg viewBox='0 0 200 200' xmlns='http://www.w3.org/2000/svg'%3E%3Cfilter id='n'%3E%3CfeTurbulence type='fractalNoise' baseFrequency='0.85' numOctaves='3'/%3E%3C/filter%3E%3Crect width='100%25' height='100%25' filter='url(%23n)'/%3E%3C/svg%3E");
        }
        .header { position: fixed; top: 0; left: 0; right: 0; z-index: 50; background: var(--header-bg); backdrop-filter: blur(24px); padding: 16px 32px; display: flex; justify-content: space-between; align-items: center; border-bottom: 1px solid rgba(var(--ink), 0.06); }
        .brand { display: flex; align-items: center; gap: 14px; }
        .brand-mark { width: 42px; height: auto; border-radius: 8px; background: #ffffff; display: flex; align-items: center; justify-content: center; font-family: 'Inter', sans-serif; font-weight: 700; font-size: 18px; color: #0a1628; padding: 3px; box-shadow: 0 2px 12px rgba(var(--shadow-rgb), calc(0.25 * var(--shadow-k))); }
        .nav-title { position: absolute; left: 50%; transform: translateX(-50%); font-family: 'Inter', sans-serif; font-size: 24px; font-weight: 700; color: var(--text-strong); letter-spacing: 0.06em; text-transform: uppercase; white-space: nowrap; pointer-events: none; }
        .section-rail { position: fixed; left: 0; top: 74px; bottom: 0; width: 196px; padding: 24px 14px; display: flex; flex-direction: column; gap: 6px; border-right: 1px solid rgba(var(--ink), 0.07); background: rgba(var(--card-rgb), calc(0.015 * var(--card-k))); z-index: 20; }
        .with-rail { margin-left: 196px; padding-top: 24px; }
        .section-rail { width: 220px; overflow: hidden; }
        .with-rail { margin-left: 220px; }
        .section-rail.with-banner { bottom: 38px; }
        .with-rail.with-banner { padding-bottom: 52px; }
        .rail-viewas { width: 100%; box-sizing: border-box; padding: 7px 10px; border-radius: 6px; background: rgba(var(--purple-rgb), 0.08); border: 1px solid rgba(var(--purple-rgb), 0.4); color: var(--purple-text); font-family: 'Inter', sans-serif; font-size: 12px; cursor: pointer; }
        .rail-viewas option { background: var(--surface-elev); color: var(--text-strong); }
        .rail-account { border-top: 1px solid rgba(var(--ink), 0.08); padding: 14px 4px 4px; display: flex; flex-direction: column; gap: 10px; }
        .rail-account .user-chip { align-items: flex-start; padding-left: 0; border-left: none; }
        /* Name on its own line, role badge always underneath, then email. */
        .rail-account .user-chip-main { flex-direction: column; align-items: flex-start; gap: 6px; }
        .rail-account .user-badge-admin, .rail-account .user-badge-platform, .rail-account .user-badge-member { text-transform: uppercase; }
        .rail-account .user-chip-email { overflow-wrap: anywhere; }
        .rail-account .signout-btn { display: block; width: 100%; text-align: center; box-sizing: border-box; }
        .rail-account .signout-blocked { opacity: 0.4; cursor: not-allowed; }
        .rail-account .signout-blocked:hover { color: rgba(var(--ink), calc(0.55 * var(--text-k))); border-color: rgba(var(--ink), 0.16); background: transparent; }
        .imp-pop.imp-pop-up { top: auto; bottom: calc(100% + 10px); left: 0; right: auto; width: 300px; }
        @media (max-width: 900px) {
        .section-rail { position: static; width: auto; flex-direction: row; border-right: none; border-bottom: 1px solid rgba(var(--ink), 0.07); }
          .with-rail { margin-left: 0; }
        }
        .brand-logo { width: 100%; height: auto; display: block; position: relative; z-index: 1; }
        .brand-fallback { position: absolute; }
        .brand-mark { position: relative; overflow: hidden; }
        .brand-text { font-size: 13px; letter-spacing: 0.18em; text-transform: uppercase; color: rgba(var(--ink), calc(0.7 * var(--text-k))); font-weight: 500; }
        .user-chip { display: flex; flex-direction: column; align-items: flex-end; gap: 2px; padding-left: 20px; border-left: 1px solid rgba(var(--ink), 0.12); }
        .user-chip-main { display: flex; align-items: center; gap: 8px; }
        .user-chip-name { font-size: 13px; letter-spacing: 0.04em; text-transform: none; color: var(--text-strong); font-weight: 500; }
        .user-chip-email { font-size: 11px; letter-spacing: 0.02em; text-transform: none; color: rgba(var(--ink), calc(0.4 * var(--text-k))); }
        .user-badge-admin { font-size: 9px; letter-spacing: 0.14em; font-weight: 700; color: var(--success-text); background: rgba(var(--success-rgb), 0.12); border: 1px solid rgba(var(--success-rgb), 0.4); padding: 2px 7px; border-radius: 3px; }
        .imp-banner { position: fixed; bottom: 0; left: 0; right: 0; z-index: 60; display: flex; align-items: center; justify-content: center; gap: 14px; padding: 9px 20px; background: var(--purple-solid); color: var(--purple-text); font-family: 'Inter', sans-serif; font-size: 13px; font-weight: 500; }
        .imp-banner-dot { width: 8px; height: 8px; border-radius: 50%; background: var(--purple-solid); animation: pulse 2s ease-in-out infinite; }
        .imp-exit-btn { padding: 4px 14px; border-radius: 6px; background: var(--purple-solid); border: none; color: var(--text-strong); font-family: 'Inter', sans-serif; font-size: 12px; font-weight: 600; cursor: pointer; }
        .imp-exit-btn:hover { background: var(--surface-elev); }
        .imp-wrap { position: relative; }
        .imp-pop { position: absolute; right: 0; top: calc(100% + 10px); width: 320px; background: var(--surface-elev); border: 1px solid rgba(var(--purple-rgb), 0.4); border-radius: 12px; padding: 18px; z-index: 70; box-shadow: 0 12px 40px rgba(var(--shadow-rgb), calc(0.5 * var(--shadow-k))); display: flex; flex-direction: column; gap: 12px; }
        .imp-pop-title { font-size: 11px; letter-spacing: 0.14em; text-transform: uppercase; color: var(--purple-text); font-weight: 600; }
        .imp-pop-actions { display: flex; justify-content: flex-end; gap: 10px; }
        .imp-pop-error { color: var(--danger-text); font-size: 12px; }
        .imp-pop-note { font-size: 11px; color: rgba(var(--ink), calc(0.4 * var(--text-k))); line-height: 1.6; text-transform: none; letter-spacing: 0; }
        .user-badge-platform { font-size: 9px; letter-spacing: 0.14em; font-weight: 700; color: var(--purple-text); background: rgba(var(--purple-rgb), 0.12); border: 1px solid rgba(var(--purple-rgb), 0.4); padding: 2px 7px; border-radius: 3px; }
        .user-badge-member { font-size: 9px; letter-spacing: 0.14em; font-weight: 700; color: rgba(var(--accent-rgb), 0.9); background: rgba(var(--accent-rgb), 0.1); border: 1px solid rgba(var(--accent-rgb), 0.35); padding: 2px 7px; border-radius: 3px; }
        .signout-btn { font-size: 11px; letter-spacing: 0.12em; text-transform: uppercase; color: rgba(var(--ink), calc(0.55 * var(--text-k))); border: 1px solid rgba(var(--ink), 0.16); border-radius: 6px; padding: 6px 14px; text-decoration: none; transition: all 0.15s ease; white-space: nowrap; }
        .signout-btn:hover { color: var(--text-strong); border-color: rgba(var(--danger-rgb), 0.5); background: rgba(var(--danger-rgb), 0.08); }
        .header-meta { font-size: 12px; letter-spacing: 0.15em; text-transform: uppercase; color: rgba(var(--ink), calc(0.4 * var(--text-k))); display: flex; gap: 24px; align-items: center; }
        .status-dot { width: 8px; height: 8px; border-radius: 50%; background: var(--success-solid); box-shadow: 0 0 12px rgba(var(--success-rgb), 0.6); animation: pulse 2s ease-in-out infinite; }
        .status-dot.stale { background: var(--danger-solid); box-shadow: 0 0 12px rgba(var(--danger-rgb), 0.7); }
        .status-update-btn { background: none; border: none; padding: 0; cursor: pointer; font-family: inherit; font-size: inherit; letter-spacing: inherit; text-transform: inherit; color: var(--danger-text); font-weight: 600; }
        .theme-toggle { display: inline-flex; align-items: center; justify-content: center; width: 32px; height: 32px; border-radius: 8px; border: 1px solid rgba(255, 255, 255, 0.2); background: rgba(255, 255, 255, 0.06); color: #ffffff; cursor: pointer; padding: 0; transition: background 0.15s ease; }
        .theme-toggle:hover { background: rgba(255, 255, 255, 0.14); }
        .status-update-btn:hover { color: var(--text-strong); text-decoration: underline; }
        @keyframes pulse { 0%, 100% { opacity: 1; } 50% { opacity: 0.4; } }

        .hero { position: relative; z-index: 10; padding: 64px 32px 32px; max-width: 1800px; margin: 0 auto; }
        .eyebrow { font-size: 12px; letter-spacing: 0.3em; text-transform: uppercase; color: #6ba4ff; margin-bottom: 24px; opacity: 0; transform: translateY(20px); animation: ${mounted ? 'fadeUp 0.8s cubic-bezier(0.16, 1, 0.3, 1) 0.1s forwards' : 'none'}; }
        .title { font-family: 'Inter', sans-serif; font-size: clamp(40px, 6vw, 72px); font-weight: 500; letter-spacing: -0.03em; line-height: 0.95; margin: 0; color: #ffffff; opacity: 0; transform: translateY(30px); animation: ${mounted ? 'fadeUp 1s cubic-bezier(0.16, 1, 0.3, 1) 0.25s forwards' : 'none'}; }
        .title-accent { font-style: italic; color: var(--accent-text); font-weight: 400; }
        @keyframes fadeUp { to { opacity: 1; transform: translateY(0); } }

        .tabs-section { position: relative; z-index: 10; padding: 0 32px; max-width: 1800px; margin: 0 auto 24px; }
        .tabs-pill { display: inline-flex; background: rgba(var(--card-rgb), calc(0.04 * var(--card-k))); border: 1px solid rgba(var(--ink), 0.1); border-radius: 999px; padding: 6px; gap: 4px; backdrop-filter: blur(20px); }
        .welfare-locked { max-width: 560px; margin: 80px auto; text-align: center; background: rgba(var(--card-rgb), calc(0.03 * var(--card-k))); border: 1px solid rgba(var(--ink), 0.1); border-radius: 14px; padding: 44px 40px; }
        .welfare-locked-icon { font-size: 40px; margin-bottom: 18px; opacity: 0.8; }
        .welfare-locked h2 { font-family: 'Inter', sans-serif; font-size: 24px; margin: 0 0 14px; color: var(--text-strong); }
        .welfare-locked p { color: rgba(var(--ink), calc(0.6 * var(--text-k))); font-size: 14px; line-height: 1.7; margin: 0 0 14px; }
        .welfare-locked-sub { font-size: 13px !important; color: rgba(var(--ink), calc(0.45 * var(--text-k))) !important; }
        .welfare-grant-banner { display: flex; align-items: center; gap: 12px; padding: 12px 18px; margin-bottom: 18px; background: rgba(var(--success-rgb), 0.08); border: 1px solid rgba(var(--success-rgb), 0.35); border-radius: 10px; color: rgba(var(--ink), calc(0.8 * var(--text-k))); font-size: 13px; }
        .welfare-grant-banner.ending { background: rgba(var(--warn-rgb), 0.1); border-color: rgba(var(--warn-rgb), 0.45); color: var(--warn-text); }
        .grant-panel { background: rgba(var(--accent-rgb), 0.05); border: 1px solid rgba(var(--accent-rgb), 0.22); border-radius: 12px; padding: 20px 24px; margin-bottom: 22px; }
        .grant-panel-title { font-size: 11px; letter-spacing: 0.16em; text-transform: uppercase; color: rgba(var(--accent-rgb), 0.9); font-weight: 600; margin-bottom: 14px; }
        .grant-form { display: flex; gap: 10px; align-items: center; flex-wrap: wrap; margin-bottom: 16px; }
        .grant-select { flex: 1; min-width: 320px; }
        .grant-input { flex: 1; min-width: 240px; padding: 9px 14px; border-radius: 8px; background: rgba(var(--card-rgb), calc(0.05 * var(--card-k))); border: 1px solid rgba(var(--ink), 0.16); color: var(--text-strong); font-family: 'Inter', sans-serif; font-size: 13px; }
        .grant-table td, .grant-table th { font-size: 12px; }
        .grant-row-dim td { opacity: 0.45; }
        .grant-active { color: var(--success-text); font-weight: 600; }
        .grant-expired { color: rgba(var(--ink), calc(0.4 * var(--text-k))); }
        .grant-revoked { color: var(--danger-text); }
        .grant-empty { color: rgba(var(--ink), calc(0.45 * var(--text-k))); font-size: 13px; font-style: italic; }
        .roles-table td.roles-role { vertical-align: top; text-align: left; font-weight: 600; color: var(--text-strong); }
        .roles-table td.roles-cando { vertical-align: top; text-align: left; white-space: normal; min-width: 280px; max-width: 380px; color: rgba(var(--ink), calc(0.7 * var(--text-k))); font-size: 12px; }
        .roles-table td.roles-left { text-align: left; }
        .tab-intro { font-family: 'Inter', sans-serif; font-size: 15px; font-weight: 700; line-height: 1.6; letter-spacing: 0.06em; text-transform: uppercase; color: var(--text-strong); margin: 0 0 22px; padding: 2px 0 2px 14px; border-left: 4px solid var(--accent-a); }
        .roles-intro { font-size: 13px; line-height: 1.7; color: rgba(var(--ink), calc(0.62 * var(--text-k))); text-align: center; margin: 4px auto 28px; }
        /* Tailwind's reset removes list bullets, so they are turned back on here. */
        .roles-points { list-style: disc; margin: 0; padding-left: 18px; }
        .roles-points li { margin: 3px 0; line-height: 1.6; }
        .roles-points li::marker { color: rgba(var(--accent-rgb), 0.8); }
        .roles-table tr.roles-group-start td { border-top: 2px solid rgba(var(--accent-rgb), 0.25); }
        .welfare-notes { background: rgba(var(--accent-rgb), 0.05); border: 1px solid rgba(var(--accent-rgb), 0.2); border-radius: 10px; padding: 18px 22px; margin-bottom: 22px; }
        .welfare-notes-title { font-size: 11px; letter-spacing: 0.16em; text-transform: uppercase; color: rgba(var(--accent-rgb), 0.9); font-weight: 600; margin-bottom: 12px; }
        .welfare-notes ul { margin: 0; padding-left: 20px; }
        .welfare-notes li { color: rgba(var(--ink), calc(0.62 * var(--text-k))); font-size: 13px; line-height: 1.75; }
        .welfare-notes strong { color: rgba(var(--ink), calc(0.9 * var(--text-k))); font-weight: 600; }
        .welfare-table td.num { text-align: right; font-variant-numeric: tabular-nums; font-weight: 600; }
        .welfare-table th { white-space: nowrap; }
        .welfare-row-blank td { color: rgba(var(--ink), calc(0.28 * var(--text-k))); }
        .welfare-missing { color: var(--warn-text); font-size: 11px; font-style: italic; }
        .welfare-wire { font-weight: 600; color: var(--success-text); }
        .welfare-total-row td { border-top: 2px solid rgba(var(--accent-rgb), 0.4); font-weight: 700; color: var(--text-strong); }
        .tab-btn { padding: 10px 24px; background: transparent; border: none; border-radius: 999px; color: rgba(var(--ink), calc(0.6 * var(--text-k))); font-size: 13px; font-weight: 500; cursor: pointer; transition: all 0.2s ease; font-family: 'Inter', sans-serif; }
        .tab-btn:hover { color: var(--text-strong); }
        .tab-btn.active { background: linear-gradient(135deg, var(--accent-a) 0%, var(--accent-b) 100%); color: var(--on-accent); box-shadow: 0 4px 16px rgba(var(--accent-rgb), 0.3); }

        .search-bar { position: relative; max-width: 1800px; margin: 0 auto 32px; padding: 0 32px; display: flex; align-items: center; gap: 12px; flex-wrap: wrap; }
        .search-wrapper { position: relative; flex: 1; min-width: 280px; }
        .search-input { width: 100%; padding: 16px 24px 16px 56px; background: rgba(var(--card-rgb), calc(0.05 * var(--card-k))); border: 1px solid rgba(var(--ink), 0.12); border-radius: 16px; color: var(--text-strong); font-size: 15px; font-family: 'Inter', sans-serif; backdrop-filter: blur(20px); transition: all 0.2s ease; outline: none; }
        .search-input:focus { border-color: rgba(var(--accent-rgb), 0.5); background: rgba(var(--ink), 0.08); box-shadow: 0 0 0 4px rgba(var(--accent-rgb), 0.1); }
        .search-input::placeholder { color: rgba(var(--ink), calc(0.35 * var(--text-k))); }
        .search-icon { position: absolute; z-index: 1; left: 20px; top: 50%; transform: translateY(-50%); color: rgba(var(--ink), calc(0.4 * var(--text-k))); pointer-events: none; }
        .search-clear { position: absolute; right: 16px; top: 50%; transform: translateY(-50%); background: rgba(var(--ink), 0.08); border: none; border-radius: 8px; padding: 6px 12px; color: rgba(var(--ink), calc(0.7 * var(--text-k))); font-size: 12px; cursor: pointer; }
        .search-clear:hover { background: rgba(var(--ink), 0.15); color: var(--text-strong); }
        .search-btn { padding: 14px 24px; background: linear-gradient(135deg, var(--accent-a) 0%, var(--accent-b) 100%); border: none; border-radius: 12px; color: var(--on-accent); font-size: 14px; font-weight: 500; cursor: pointer; transition: all 0.2s ease; font-family: 'Inter', sans-serif; box-shadow: 0 4px 16px rgba(var(--accent-rgb), 0.25); white-space: nowrap; }
        .search-btn:hover { box-shadow: 0 6px 24px rgba(var(--accent-rgb), 0.45); transform: translateY(-1px); }
        .search-btn:active { transform: translateY(0); }
        .filter-btn { display: flex; align-items: center; gap: 8px; padding: 14px 20px; background: rgba(var(--purple-rgb), 0.12); border: 1px solid rgba(var(--purple-rgb), 0.3); border-radius: 12px; color: var(--purple-text); font-size: 14px; font-weight: 500; cursor: pointer; transition: all 0.2s ease; font-family: 'Inter', sans-serif; white-space: nowrap; }
        .filter-btn:hover { background: rgba(var(--purple-rgb), 0.22); border-color: rgba(var(--purple-rgb), 0.5); color: var(--text-strong); }
        .filter-clear { padding: 14px 18px; background: transparent; border: 1px solid rgba(var(--danger-rgb), 0.3); border-radius: 12px; color: var(--danger-text); font-size: 13px; cursor: pointer; transition: all 0.2s ease; font-family: 'Inter', sans-serif; white-space: nowrap; }
        .filter-clear:hover { background: rgba(var(--danger-rgb), 0.1); color: var(--text-strong); }
        .download-excel-btn { display: flex; align-items: center; gap: 8px; padding: 14px 20px; background: rgba(var(--success-rgb), 0.12); border: 1px solid rgba(var(--success-rgb), 0.35); border-radius: 12px; color: var(--success-text); font-size: 14px; font-weight: 500; cursor: pointer; transition: all 0.2s ease; font-family: 'Inter', sans-serif; white-space: nowrap; }
        .download-excel-btn:hover { background: rgba(var(--success-rgb), 0.22); border-color: rgba(var(--success-rgb), 0.6); color: var(--text-strong); box-shadow: 0 4px 16px rgba(var(--success-rgb), 0.2); }
        .download-excel-btn:disabled { opacity: 0.4; cursor: not-allowed; }
        .download-excel-btn:disabled:hover { background: rgba(var(--success-rgb), 0.12); border-color: rgba(var(--success-rgb), 0.35); color: var(--success-text); box-shadow: none; }

        .records-search-label { flex-basis: 100%; margin-bottom: -4px; font-size: 12px; }
        .master-form-wrap { display: block; margin-bottom: 28px; }
        .master-form { width: 100%; background: var(--surface-elev); border: 1px solid rgba(var(--ink), 0.12); border-radius: 14px; box-shadow: 0 2px 10px rgba(var(--shadow-rgb), calc(0.08 * var(--shadow-k))); overflow: hidden; }
        .master-form-row { display: flex; gap: 16px; flex-wrap: wrap; padding: 16px 18px 14px; }
        .master-search-field { flex: 1; min-width: 240px; display: flex; flex-direction: column; gap: 6px; }
        .master-search-field .search-wrapper { flex: none; width: 100%; min-width: 0; }
        .master-search-label { font-size: 11px; letter-spacing: 0.06em; text-transform: uppercase; font-weight: 700; color: var(--text-strong); }
        .master-form .search-input { padding: 10px 64px 10px 36px; font-size: 14px; border-radius: 10px; }
        .master-form .search-icon { left: 12px; }
        .master-form .search-clear { right: 8px; padding: 4px 10px; font-size: 11px; }
        .master-adv-toggle { display: flex; justify-content: space-between; align-items: center; gap: 12px; padding: 10px 18px; cursor: pointer; user-select: none; border-top: 1px solid rgba(var(--ink), 0.08); }
        .master-adv-toggle:hover { background: rgba(var(--purple-rgb), 0.05); }
        .master-adv-toggle:focus-visible { outline: 2px solid rgba(var(--accent-rgb), 0.6); outline-offset: -2px; }
        .master-adv-title { display: inline-flex; align-items: center; gap: 8px; font-size: 12px; letter-spacing: 0.06em; text-transform: uppercase; font-weight: 700; color: var(--purple-text); }
        .master-adv-chevron { display: inline-flex; line-height: 1; color: var(--purple-text); flex-shrink: 0; }
        .master-adv-body { display: grid; grid-template-columns: repeat(auto-fill, minmax(210px, 1fr)); gap: 14px 16px; padding: 14px 18px 16px; border-top: 1px solid rgba(var(--ink), 0.08); }
        .master-adv-body .filter-row { margin-bottom: 0; }
        .master-adv-body .filter-row:has(.filter-payment-row) { grid-column: span 2; }
        .master-adv-body .filter-label { font-size: 10px; margin-bottom: 6px; }
        .master-adv-body .filter-input { padding: 8px 10px; font-size: 13px; border-radius: 8px; }
        .master-adv-body .filter-hint { margin-top: 4px; }
        .master-form-footer { display: flex; justify-content: flex-end; gap: 10px; padding: 12px 18px; border-top: 1px solid rgba(var(--ink), 0.08); background: rgba(var(--ink), 0.02); }
        .master-form-footer .filter-apply-btn, .master-form-footer .filter-reset-btn { padding: 9px 22px; font-size: 13px; border-radius: 8px; }
        /* Filter drawer */
        .filter-overlay { position: fixed; inset: 0; background: rgba(var(--navy-rgb), 0.6); backdrop-filter: blur(4px); z-index: 100; animation: fadeIn 0.2s ease; }
        @keyframes fadeIn { from { opacity: 0; } to { opacity: 1; } }
        .filter-drawer { position: fixed; top: 0; right: 0; bottom: 0; width: 420px; max-width: 90vw; background: linear-gradient(180deg, var(--surface-elev) 0%, var(--surface-elev) 100%); border-left: 1px solid rgba(var(--accent-rgb), 0.2); box-shadow: -8px 0 40px rgba(var(--shadow-rgb), calc(0.5 * var(--shadow-k))); z-index: 101; display: flex; flex-direction: column; animation: slideInRight 0.3s cubic-bezier(0.16, 1, 0.3, 1); }
        @keyframes slideInLeft { from { transform: translateX(-100%); } to { transform: translateX(0); }
        @keyframes slideInRight { from { transform: translateX(100%); } to { transform: translateX(0); } } }
        .filter-drawer-header { padding: 24px 28px; border-bottom: 1px solid rgba(var(--ink), 0.08); display: flex; justify-content: space-between; align-items: center; }
        .filter-drawer-header h3 { font-family: 'Inter', sans-serif; font-size: 22px; font-weight: 500; color: var(--text-strong); margin: 0; letter-spacing: -0.01em; }
        .filter-drawer-body { flex: 1; overflow-y: auto; padding: 24px 28px; }
        .filter-drawer-footer { padding: 20px 28px; border-top: 1px solid rgba(var(--ink), 0.08); display: flex; gap: 12px; justify-content: flex-end; background: rgba(var(--navy-rgb), 0.5); }
        .filter-row { margin-bottom: 20px; }
        .filter-label { display: block; font-size: 11px; letter-spacing: 0.15em; text-transform: uppercase; color: rgba(var(--ink), calc(0.6 * var(--text-k))); margin-bottom: 8px; font-weight: 500; }
        .filter-input { width: 100%; padding: 12px 14px; background: rgba(var(--card-rgb), calc(0.04 * var(--card-k))); border: 1px solid rgba(var(--ink), 0.1); border-radius: 10px; color: var(--text-strong); font-size: 14px; font-family: 'Inter', sans-serif; outline: none; transition: all 0.15s ease; }
        .filter-input:focus { border-color: rgba(var(--accent-rgb), 0.5); background: rgba(var(--ink), 0.06); box-shadow: 0 0 0 3px rgba(var(--accent-rgb), 0.1); }
        .filter-input::placeholder { color: rgba(var(--ink), calc(0.3 * var(--text-k))); }
        .filter-payment-row { display: grid; grid-template-columns: repeat(3, 1fr); gap: 8px; }
        .filter-payment-cell { display: flex; align-items: center; gap: 6px; }
        .filter-payment-op { font-size: 16px; font-weight: 600; color: var(--accent-text); min-width: 14px; text-align: center; font-family: 'Inter', sans-serif; font-variant-numeric: tabular-nums; }
        .filter-input-num { padding: 10px 12px; font-size: 13px; }
        .filter-hint { display: block; margin-top: 8px; font-size: 11px; color: rgba(var(--ink), calc(0.4 * var(--text-k))); font-style: italic; }
        .filter-apply-btn { padding: 12px 22px; background: linear-gradient(135deg, var(--accent-a) 0%, var(--accent-b) 100%); border: none; border-radius: 10px; color: var(--on-accent); font-size: 14px; font-weight: 500; cursor: pointer; font-family: 'Inter', sans-serif; }
        .filter-apply-btn:hover { box-shadow: 0 4px 16px rgba(var(--accent-rgb), 0.4); }
        .filter-reset-btn { padding: 12px 22px; background: transparent; border: 1px solid rgba(var(--ink), 0.15); border-radius: 10px; color: rgba(var(--ink), calc(0.7 * var(--text-k))); font-size: 14px; cursor: pointer; font-family: 'Inter', sans-serif; }
        .filter-reset-btn:hover { background: rgba(var(--card-rgb), calc(0.05 * var(--card-k))); color: var(--text-strong); }

        /* Style for native date input dark mode */
        input[type="date"].filter-input::-webkit-calendar-picker-indicator { filter: invert(0.8); cursor: pointer; }
        select.filter-input { appearance: none; background-image: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='12' height='8' viewBox='0 0 12 8'%3E%3Cpath fill='rgba(255,255,255,0.5)' d='M6 8L0 0h12z'/%3E%3C/svg%3E"); background-repeat: no-repeat; background-position: right 14px center; padding-right: 40px; }
        select.filter-input option { background: var(--surface-elev); color: var(--text-strong); }

        .content-section { position: relative; z-index: 10; padding: 0 32px 200px; max-width: 1800px; margin: 0 auto; }

        .coming-soon { padding: 100px 40px; text-align: center; background: rgba(var(--card-rgb), calc(0.02 * var(--card-k))); border: 1px dashed rgba(var(--ink), 0.15); border-radius: 16px; }
        .coming-soon h2 { font-family: 'Inter', sans-serif; font-size: 36px; font-weight: 500; color: rgba(var(--ink), calc(0.7 * var(--text-k))); margin: 0 0 12px; }
        .coming-soon p { color: rgba(var(--ink), calc(0.4 * var(--text-k))); margin: 0; font-size: 14px; }

        .master-dashboard { opacity: 0; transform: translateY(20px); animation: ${mounted ? 'fadeUp 0.6s cubic-bezier(0.16, 1, 0.3, 1) 0.1s forwards' : 'none'}; }
        .master-section { margin-bottom: 56px; }
        .master-section-heading { font-family: 'Inter', sans-serif; font-size: 32px; font-weight: 500; color: var(--text-strong); margin: 0 0 20px; letter-spacing: -0.02em; display: flex; align-items: baseline; gap: 20px; }
        .master-section-heading::after { content: ''; flex: 1; height: 1px; background: linear-gradient(90deg, rgba(var(--accent-rgb), 0.4) 0%, transparent 100%); }
        .master-section-count { font-family: 'Inter', sans-serif; font-size: 11px; letter-spacing: 0.2em; text-transform: uppercase; color: rgba(var(--accent-rgb), 0.8); font-weight: 500; }
        .master-meta-row { font-size: 12px; letter-spacing: 0.1em; color: rgba(var(--ink), calc(0.4 * var(--text-k))); margin-bottom: 16px; }

        .master-missing-files { display: flex; flex-wrap: wrap; gap: 8px 12px; align-items: baseline; padding: 12px 16px; margin: 0 0 16px; background: rgba(var(--warn-rgb), 0.06); border: 1px solid rgba(var(--warn-rgb), 0.25); border-left: 3px solid rgba(var(--warn-rgb), 0.7); border-radius: 8px; font-size: 13px; color: rgba(var(--warn-rgb), 0.9); }
        .master-missing-label { font-weight: 600; text-transform: uppercase; letter-spacing: 0.08em; font-size: 11px; color: rgba(var(--warn-rgb), 0.95); }
        .master-missing-list { color: rgba(var(--warn-rgb), 0.85); }
        .master-missing-files-none { background: rgba(var(--success-rgb), 0.05); border-color: rgba(var(--success-rgb), 0.25); border-left-color: rgba(var(--success-rgb), 0.7); color: rgba(var(--success-rgb), 0.9); font-style: italic; font-size: 12px; }

        /* File timelines (Terminated + New Members tables) */
        .file-timelines { display: flex; flex-direction: column; gap: 10px; margin: 0 0 16px; padding: 14px 18px; background: rgba(var(--warn-rgb), 0.06); border: 1px solid rgba(var(--warn-rgb), 0.25); border-left: 3px solid rgba(var(--warn-rgb), 0.7); border-radius: 8px; }
        .file-timelines-toggle { display: flex; justify-content: space-between; align-items: center; gap: 12px; cursor: pointer; user-select: none; }
        .file-timelines-toggle:focus-visible { outline: 2px solid rgba(var(--accent-rgb), 0.6); outline-offset: 4px; border-radius: 4px; }
        .file-timelines-chevron { display: inline-flex; line-height: 1; color: rgba(var(--warn-rgb), 0.95); flex-shrink: 0; }
        .file-timelines-heading { font-weight: 600; text-transform: uppercase; letter-spacing: 0.08em; font-size: 11px; color: rgba(var(--warn-rgb), 0.95); margin-bottom: 4px; }
        .file-timeline-row { display: flex; flex-direction: column; gap: 3px; padding: 8px 0; border-bottom: 1px dotted rgba(var(--ink), 0.06); }
        .file-timeline-row:last-child { border-bottom: none; padding-bottom: 0; }
        .file-timeline-row:first-of-type { padding-top: 0; }
        .file-timeline-header { font-size: 13px; color: rgba(var(--warn-rgb), 0.95); }
        .file-timeline-name { font-weight: 600; color: rgba(var(--ink), calc(0.95 * var(--text-k))); }
        .file-timeline-last-label { color: rgba(var(--ink), calc(0.55 * var(--text-k))); font-size: 11px; text-transform: uppercase; letter-spacing: 0.08em; }
        .file-timeline-last { color: var(--warn-text); font-weight: 600; }
        .file-timeline-history { font-size: 11px; color: rgba(var(--ink), calc(0.6 * var(--text-k))); font-family: 'Inter', sans-serif; font-variant-numeric: tabular-nums; margin-left: 4px; }
        .file-timeline-entry { margin-right: 14px; white-space: nowrap; }
        .file-timeline-month { color: rgba(var(--ink), calc(0.6 * var(--text-k))); }
        .file-timeline-check { color: var(--success-text); font-weight: 700; }
        .file-timeline-missing { color: var(--danger-text); font-style: italic; }

        /* Upload Files button lives in the All Info search bar */
        .upload-files-wrap { display: inline-flex; flex-direction: column; align-items: center; gap: 4px; margin-left: 8px; }
        .upload-files-btn { background: rgba(var(--accent-rgb), 0.15); color: var(--accent-text); border: 1px solid rgba(var(--accent-rgb), 0.4); padding: 8px 18px; border-radius: 6px; font-family: 'Inter', sans-serif; font-size: 12px; letter-spacing: 0.15em; text-transform: uppercase; font-weight: 600; cursor: pointer; transition: all 0.15s ease; white-space: nowrap; }
        .upload-files-btn:hover { background: rgba(var(--accent-rgb), 0.25); border-color: rgba(var(--accent-rgb), 0.7); }
        .upload-files-hint { font-size: 10px; color: rgba(var(--ink), calc(0.4 * var(--text-k))); letter-spacing: 0.03em; font-style: italic; text-align: center; }
        .upload-modal-overlay { position: fixed; inset: 0; background: rgba(var(--shadow-rgb), calc(0.65 * var(--shadow-k))); backdrop-filter: blur(3px); z-index: 90; animation: fadeIn 0.2s ease; }
        .upload-modal { position: fixed; top: 50%; left: 50%; transform: translate(-50%, -50%); width: min(1000px, 92vw); max-height: 88vh; background: var(--surface-elev); border: 1px solid rgba(var(--accent-rgb), 0.3); border-radius: 16px; z-index: 100; display: flex; flex-direction: column; box-shadow: 0 20px 60px rgba(var(--shadow-rgb), calc(0.5 * var(--shadow-k))); animation: fadeIn 0.2s ease; }
        .upload-modal-header { display: flex; align-items: center; justify-content: space-between; padding: 20px 26px; border-bottom: 1px solid rgba(var(--ink), 0.08); }
        .upload-modal-header h3 { margin: 0; font-family: 'Inter', sans-serif; font-size: 22px; font-weight: 500; color: var(--text-strong); }
        .upload-modal-controls { display: flex; align-items: center; gap: 12px; padding: 16px 26px; border-bottom: 1px solid rgba(var(--ink), 0.06); background: rgba(var(--accent-rgb), 0.04); }
        .upload-month-label { font-size: 12px; text-transform: uppercase; letter-spacing: 0.15em; color: rgba(var(--ink), calc(0.6 * var(--text-k))); font-weight: 600; }
        .upload-select { background: rgba(var(--navy-rgb), 0.9); color: var(--text-strong); border: 1px solid rgba(var(--accent-rgb), 0.3); padding: 6px 10px; border-radius: 4px; font-family: 'Inter', sans-serif; font-size: 13px; cursor: pointer; }
        .upload-hint { font-size: 11px; color: rgba(var(--ink), calc(0.4 * var(--text-k))); font-style: italic; margin-left: 8px; }
        .upload-modal-body { padding: 8px 26px 8px; overflow-y: auto; flex: 1; }
        .upload-table { width: 100%; border-collapse: collapse; font-size: 13px; }
        .upload-table thead th { text-align: left; padding: 12px 8px; color: var(--text-strong); font-size: 12px; letter-spacing: 0.06em; text-transform: uppercase; font-weight: 700; border-bottom: 1px solid rgba(var(--ink), 0.1); position: sticky; top: 0; background: var(--surface-elev); z-index: 1; }
        .upload-table tbody td { padding: 10px 8px; border-bottom: 1px dotted rgba(var(--ink), 0.05); vertical-align: middle; }
        .upload-table tbody tr:last-child td { border-bottom: none; }
        .upload-col-name { width: 22%; color: rgba(var(--ink), calc(0.9 * var(--text-k))); font-weight: 500; }
        .upload-col-file { width: 33%; white-space: nowrap; }
        .file-picker-btn { display: inline-block; background: #ffffff; color: #051433; padding: 6px 14px; border-radius: 4px; font-family: 'Inter', sans-serif; font-size: 12px; font-weight: 600; letter-spacing: 0.05em; cursor: pointer; border: 1px solid rgba(0, 0, 0, 0.15); transition: background 0.15s ease, box-shadow 0.15s ease; white-space: nowrap; vertical-align: middle; }
        .file-picker-btn:hover { background: #f0f0f0; box-shadow: 0 2px 6px rgba(0, 0, 0, 0.25); }
        .file-picker-btn:has(input:disabled) { opacity: 0.5; cursor: not-allowed; }
        .file-picker-name { display: inline-block; margin-left: 10px; font-size: 11px; color: rgba(var(--ink), calc(0.85 * var(--text-k))); font-family: 'Inter', sans-serif; font-variant-numeric: tabular-nums; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; max-width: 240px; vertical-align: middle; }
        .file-picker-cancel { display: inline-block; margin-left: 8px; background: transparent; color: rgba(var(--danger-rgb), 0.85); border: 1px solid rgba(var(--danger-rgb), 0.4); padding: 3px 10px; border-radius: 3px; font-family: 'Inter', sans-serif; font-size: 10px; letter-spacing: 0.1em; text-transform: uppercase; font-weight: 600; cursor: pointer; vertical-align: middle; transition: all 0.15s ease; }
        .file-picker-cancel:hover:not(:disabled) { background: rgba(var(--danger-rgb), 0.15); border-color: rgba(var(--danger-rgb), 0.7); }
        .file-picker-cancel:disabled { opacity: 0.3; cursor: not-allowed; }
        .upload-col-action { width: 45%; }
        .upload-row-btn { background: rgba(var(--accent-rgb), 0.15); color: var(--accent-text); border: 1px solid rgba(var(--accent-rgb), 0.4); padding: 5px 14px; border-radius: 4px; font-family: 'Inter', sans-serif; font-size: 11px; letter-spacing: 0.1em; text-transform: uppercase; font-weight: 600; cursor: pointer; transition: all 0.15s ease; margin-right: 6px; }
        .upload-row-btn:hover:not(:disabled) { background: rgba(var(--accent-rgb), 0.25); }
        .upload-row-btn:disabled { opacity: 0.4; cursor: not-allowed; }
        .upload-override-btn { background: rgba(var(--warn-rgb), 0.15); color: var(--warn-text); border-color: rgba(var(--warn-rgb), 0.4); }
        .upload-override-btn:hover { background: rgba(var(--warn-rgb), 0.25); }
        .upload-cancel-btn { background: rgba(var(--danger-rgb), 0.1); color: var(--danger-text); border-color: rgba(var(--danger-rgb), 0.35); }
        .upload-cancel-btn:hover { background: rgba(var(--danger-rgb), 0.2); }
        .upload-status-muted { color: rgba(var(--ink), calc(0.3 * var(--text-k))); font-size: 12px; }
        .upload-status-progress { color: var(--warn-text); font-size: 12px; font-style: italic; }
        .upload-status-success { color: var(--success-text); font-size: 12px; }
        .upload-status-error { color: var(--danger-text); font-size: 12px; }
        .upload-exists-prompt { display: flex; flex-direction: column; gap: 6px; }
        .upload-exists-msg { font-size: 12px; color: rgba(var(--warn-rgb), 0.95); background: rgba(var(--warn-rgb), 0.08); border: 1px solid rgba(var(--warn-rgb), 0.3); padding: 6px 10px; border-radius: 4px; }
        .upload-existing-list { list-style: none; padding: 0; margin: 0; display: flex; flex-direction: column; gap: 4px; }
        .upload-existing-row { display: flex; align-items: center; gap: 8px; padding: 4px 8px; background: rgba(var(--card-rgb), calc(0.03 * var(--card-k))); border: 1px solid rgba(var(--ink), 0.06); border-radius: 4px; }
        .upload-existing-size { font-size: 11px; color: rgba(var(--ink), calc(0.5 * var(--text-k))); font-family: 'Inter', sans-serif; font-variant-numeric: tabular-nums; margin-right: auto; }
        .upload-existing-link { color: var(--accent-text); text-decoration: underline; font-size: 12px; font-family: 'Inter', sans-serif; font-variant-numeric: tabular-nums; word-break: break-all; }
        .upload-existing-link:hover { color: var(--accent-text); }
        .upload-exists-actions { display: flex; gap: 6px; margin-top: 4px; }
        .upload-add-new-row { margin-top: 6px; }
        .upload-addnew-btn { background: rgba(var(--success-rgb), 0.15); color: var(--success-text); border: 1px solid rgba(var(--success-rgb), 0.4); }
        .upload-addnew-btn:hover { background: rgba(var(--success-rgb), 0.25); border-color: rgba(var(--success-rgb), 0.7); }
        .upload-notice { padding: 12px 16px; margin-bottom: 14px; background: rgba(var(--success-rgb), 0.08); border: 1px solid rgba(var(--success-rgb), 0.3); border-left: 3px solid rgba(var(--success-rgb), 0.7); border-radius: 6px; font-size: 12px; color: rgba(var(--success-rgb), 0.95); }

        /* ==================== BILLING TAB ==================== */
        .bt-sheet-viewer { background: rgba(var(--card-rgb), calc(0.02 * var(--card-k))); border: 1px solid rgba(var(--ink), 0.08); border-radius: 12px; overflow: hidden; margin-bottom: 32px; backdrop-filter: blur(20px); }
        .bt-sheet-tabs { display: flex; flex-wrap: wrap; gap: 2px; padding: 8px 8px 0; background: rgba(var(--accent-rgb), 0.06); border-bottom: 1px solid rgba(var(--ink), 0.08); }
        .bt-sheet-tab { background: rgba(var(--card-rgb), calc(0.04 * var(--card-k))); color: rgba(var(--ink), calc(0.6 * var(--text-k))); border: 1px solid rgba(var(--ink), 0.08); border-bottom: none; padding: 8px 16px; border-radius: 6px 6px 0 0; font-family: 'Inter', sans-serif; font-size: 12px; font-weight: 500; cursor: pointer; transition: all 0.15s ease; }
        .bt-sheet-tab:hover { background: rgba(var(--ink), 0.08); color: rgba(var(--ink), calc(0.85 * var(--text-k))); }
        .bt-sheet-tab.active { background: rgba(var(--accent-rgb), 0.2); color: var(--accent-text); border-color: rgba(var(--accent-rgb), 0.5); }
        .bt-sheet-scroll { max-height: 640px; overflow: auto; background: #ffffff; }
        .bt-sheet-table { border-collapse: collapse; font-size: 12px; font-family: 'Calibri', 'Segoe UI', Arial, sans-serif; color: #000000; background: #ffffff; }
        .bt-sheet-table td { padding: 3px 6px; border: 1px solid #d4d4d4; white-space: nowrap; vertical-align: middle; overflow: hidden; text-overflow: ellipsis; }

        /* Approve button on chat entries (Billing tab only) */
        .update-approve-btn { background: rgba(var(--pink-rgb), 0.15); color: var(--pink-text); border: 1px solid rgba(var(--pink-rgb), 0.5); padding: 6px 14px; border-radius: 5px; font-family: 'Inter', sans-serif; font-size: 11px; letter-spacing: 0.1em; text-transform: uppercase; font-weight: 700; cursor: pointer; margin-left: 6px; transition: all 0.15s ease; }
        .update-approve-btn:hover { background: rgba(var(--pink-rgb), 0.28); border-color: rgba(var(--pink-rgb), 0.85); }
        .update-approved-tag { display: inline-block; background: rgba(var(--success-rgb), 0.15); color: var(--success-text); border: 1px solid rgba(var(--success-rgb), 0.5); padding: 6px 14px; border-radius: 5px; font-family: 'Inter', sans-serif; font-size: 11px; letter-spacing: 0.1em; text-transform: uppercase; font-weight: 700; margin-left: 6px; cursor: default; user-select: none; }

        /* Approval passcode modal */
        .approval-modal { position: fixed; top: 50%; left: 50%; transform: translate(-50%, -50%); width: 440px; max-width: 90vw; background: rgba(var(--navy-rgb), 0.96); border: 1px solid rgba(var(--ink), 0.12); border-radius: 12px; backdrop-filter: blur(20px); z-index: 1001; box-shadow: 0 20px 80px rgba(var(--shadow-rgb), calc(0.6 * var(--shadow-k))); }
        .approval-modal-header { display: flex; justify-content: space-between; align-items: center; padding: 18px 26px; border-bottom: 1px solid rgba(var(--ink), 0.08); }
        .approval-modal-header h3 { margin: 0; font-family: 'Inter', sans-serif; font-size: 20px; color: var(--text-strong); font-weight: 500; }
        .approval-modal-body { padding: 22px 26px; }
        .approval-modal-info { margin: 0 0 20px; font-size: 13px; color: rgba(var(--ink), calc(0.7 * var(--text-k))); line-height: 1.5; }
        .approval-modal-info strong { color: rgba(var(--ink), calc(0.95 * var(--text-k))); }
        .approval-modal-label { display: block; margin-bottom: 8px; font-size: 11px; letter-spacing: 0.1em; text-transform: uppercase; color: rgba(var(--ink), calc(0.55 * var(--text-k))); font-weight: 600; }
        .approval-passcode-input { width: 100%; background: rgba(var(--card-rgb), calc(0.04 * var(--card-k))); border: 1px solid rgba(var(--ink), 0.15); color: var(--text-strong); padding: 10px 14px; border-radius: 6px; font-family: 'Inter', sans-serif; font-size: 14px; outline: none; transition: border-color 0.15s ease; }
        .approval-passcode-input:focus { border-color: rgba(var(--accent-rgb), 0.6); }
        .approval-error { margin-top: 10px; color: var(--danger-text); font-size: 12px; }
        .approval-modal-footer { display: flex; justify-content: flex-end; gap: 10px; padding: 14px 26px; border-top: 1px solid rgba(var(--ink), 0.08); }
        .approval-submit-btn { background: rgba(var(--pink-rgb), 0.2); color: var(--pink-text); border: 1px solid rgba(var(--pink-rgb), 0.6); padding: 8px 22px; border-radius: 6px; font-family: 'Inter', sans-serif; font-size: 12px; letter-spacing: 0.15em; text-transform: uppercase; font-weight: 700; cursor: pointer; transition: all 0.15s ease; }
        .approval-submit-btn:hover:not(:disabled) { background: rgba(var(--pink-rgb), 0.35); border-color: rgba(var(--pink-rgb), 0.85); }
        .approval-submit-btn:disabled { opacity: 0.5; cursor: not-allowed; }
        .approval-passcode-input:disabled { opacity: 0.5; cursor: not-allowed; }
        .upload-modal-footer { padding: 16px 26px; border-top: 1px solid rgba(var(--ink), 0.08); display: flex; justify-content: flex-end; }

        .master-table-wrapper { background: rgba(var(--card-rgb), calc(0.02 * var(--card-k))); border: 1px solid rgba(var(--ink), 0.08); border-radius: 16px; overflow: auto; max-height: 65vh; backdrop-filter: blur(20px); }

        /* Consultant tab specific containers */
        .consultant-dashboard { opacity: 0; transform: translateY(20px); animation: ${mounted ? 'fadeUp 0.6s cubic-bezier(0.16, 1, 0.3, 1) 0.1s forwards' : 'none'}; }
        .consultant-meta-row { font-size: 12px; letter-spacing: 0.1em; color: rgba(var(--ink), calc(0.4 * var(--text-k))); margin-bottom: 16px; }
        .consultant-count-line { color: rgba(var(--ink), calc(0.55 * var(--text-k))); font-size: 13px; margin-bottom: 16px; padding-left: 4px; }
        .consultant-count-line strong { color: var(--accent-text); font-weight: 600; }
        .consultant-table-wrapper { background: rgba(var(--card-rgb), calc(0.02 * var(--card-k))); border: 1px solid rgba(var(--ink), 0.08); border-radius: 16px; overflow: auto; max-height: 70vh; backdrop-filter: blur(20px); }
        .consultant-section { margin-bottom: 56px; }
        .consultant-section-heading { font-family: 'Inter', sans-serif; font-size: 28px; font-weight: 500; color: var(--text-strong); margin: 0 0 20px; letter-spacing: -0.02em; display: flex; align-items: baseline; gap: 20px; }
        .consultant-section-heading::after { content: ''; flex: 1; height: 1px; background: linear-gradient(90deg, rgba(var(--accent-rgb), 0.4) 0%, transparent 100%); }
        .consultant-section-count { font-family: 'Inter', sans-serif; font-size: 11px; letter-spacing: 0.2em; text-transform: uppercase; color: rgba(var(--accent-rgb), 0.8); font-weight: 500; }

        /* Billing tab */
        .billing-dashboard { opacity: 0; transform: translateY(20px); animation: ${mounted ? 'fadeUp 0.6s cubic-bezier(0.16, 1, 0.3, 1) 0.1s forwards' : 'none'}; }
        .billing-header-row { display: flex; align-items: center; justify-content: space-between; gap: 24px; margin-bottom: 32px; flex-wrap: wrap; }
        .billing-title-block h2 { font-family: 'Inter', sans-serif; font-size: 32px; font-weight: 500; color: var(--text-strong); margin: 0 0 6px; letter-spacing: -0.02em; }
        .billing-title-block .billing-subtitle { font-size: 12px; letter-spacing: 0.15em; text-transform: uppercase; color: rgba(var(--accent-rgb), 0.8); }
        .billing-actions { display: flex; gap: 10px; align-items: center; flex-wrap: wrap; }
        .billing-source-slot { margin-bottom: 16px; padding: 14px 16px; background: rgba(var(--card-rgb), calc(0.03 * var(--card-k))); border: 1px solid rgba(var(--ink), 0.08); border-radius: 8px; }
        .billing-source-label { color: var(--text-strong); font-weight: 600; font-size: 13px; margin-bottom: 8px; letter-spacing: 0.05em; }
        .billing-source-picker { display: flex; gap: 12px; align-items: center; }
        .billing-source-filename { color: rgba(var(--ink), calc(0.65 * var(--text-k))); font-size: 12px; font-family: 'Inter', sans-serif; font-variant-numeric: tabular-nums; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; flex: 1; min-width: 0; }
        .billing-download-btn { background: rgba(var(--accent-rgb), 0.15); color: var(--accent-text); border: 1px solid rgba(var(--accent-rgb), 0.4); padding: 10px 20px; border-radius: 6px; font-family: 'Inter', sans-serif; font-size: 12px; letter-spacing: 0.15em; text-transform: uppercase; font-weight: 600; cursor: pointer; transition: all 0.15s ease; white-space: nowrap; display: inline-flex; align-items: center; }
        .billing-download-btn:hover { background: rgba(var(--accent-rgb), 0.28); border-color: rgba(var(--accent-rgb), 0.7); }

        /* ==================== CONSULTANT TAB (Lambda-driven) ==================== */
        .consultant-dashboard { padding: 32px 40px; max-width: 1600px; margin: 0 auto; }
        .consultant-header-row { display: flex; align-items: center; justify-content: space-between; gap: 24px; margin-bottom: 24px; flex-wrap: wrap; }
        .consultant-title-block h2 { font-family: 'Inter', sans-serif; font-size: 32px; font-weight: 500; color: var(--text-strong); margin: 0 0 6px; letter-spacing: -0.02em; }
        .consultant-title-block .consultant-subtitle { font-size: 12px; letter-spacing: 0.15em; text-transform: uppercase; color: rgba(var(--accent-rgb), 0.8); }
        .consultant-actions { display: flex; gap: 10px; align-items: center; flex-wrap: wrap; }
        .consultant-month-select { background: rgba(var(--navy-rgb), 0.9); color: var(--text-strong); border: 1px solid rgba(var(--ink), 0.15); padding: 9px 14px; border-radius: 6px; font-family: 'Inter', sans-serif; font-size: 13px; cursor: pointer; min-width: 200px; }
        .consultant-month-select:focus { outline: none; border-color: rgba(var(--accent-rgb), 0.6); }
        .consultant-month-select option { background: var(--surface-elev); color: var(--text-strong); }
        .consultant-new-month-btn { background: rgba(var(--card-rgb), calc(0.05 * var(--card-k))); color: rgba(var(--ink), calc(0.85 * var(--text-k))); border: 1px solid rgba(var(--ink), 0.15); padding: 9px 16px; border-radius: 6px; font-family: 'Inter', sans-serif; font-size: 12px; font-weight: 600; cursor: pointer; transition: all 0.15s ease; white-space: nowrap; }
        .consultant-new-month-btn:hover { background: rgba(var(--ink), 0.1); border-color: rgba(var(--ink), 0.3); }

        .consultant-error { background: rgba(var(--pink-rgb), 0.1); border: 1px solid rgba(var(--pink-rgb), 0.4); color: var(--pink-text); padding: 12px 16px; border-radius: 8px; margin-bottom: 20px; display: flex; justify-content: space-between; align-items: center; font-size: 13px; }
        .consultant-error-dismiss { background: none; border: none; color: var(--pink-text); font-size: 12px; cursor: pointer; font-weight: 600; letter-spacing: 0.1em; text-transform: uppercase; }

        .consultant-empty-state { padding: 60px 32px; text-align: center; background: rgba(var(--card-rgb), calc(0.02 * var(--card-k))); border: 1px dashed rgba(var(--ink), 0.1); border-radius: 12px; }
        .consultant-empty-state h3 { color: var(--text-strong); font-family: 'Inter', sans-serif; font-weight: 500; font-size: 22px; margin: 0 0 8px; }
        .consultant-empty-state p { color: rgba(var(--ink), calc(0.6 * var(--text-k))); margin: 0 0 20px; }

        .consultant-primary-btn { background: rgba(var(--accent-rgb), 0.2); color: var(--accent-text); border: 1px solid rgba(var(--accent-rgb), 0.5); padding: 10px 22px; border-radius: 6px; font-family: 'Inter', sans-serif; font-size: 12px; letter-spacing: 0.15em; text-transform: uppercase; font-weight: 700; cursor: pointer; transition: all 0.15s ease; white-space: nowrap; }
        .consultant-primary-btn:hover:not(:disabled) { background: rgba(var(--accent-rgb), 0.32); border-color: rgba(var(--accent-rgb), 0.8); }
        .consultant-primary-btn:disabled { opacity: 0.5; cursor: not-allowed; }
        .consultant-secondary-btn { background: rgba(var(--card-rgb), calc(0.05 * var(--card-k))); color: rgba(var(--ink), calc(0.85 * var(--text-k))); border: 1px solid rgba(var(--ink), 0.15); padding: 10px 22px; border-radius: 6px; font-family: 'Inter', sans-serif; font-size: 12px; letter-spacing: 0.15em; text-transform: uppercase; font-weight: 600; cursor: pointer; transition: all 0.15s ease; }
        .consultant-secondary-btn:hover { background: rgba(var(--ink), 0.1); }

        .consultant-upload-panel { background: rgba(var(--card-rgb), calc(0.02 * var(--card-k))); border: 1px solid rgba(var(--ink), 0.08); border-radius: 12px; padding: 24px; margin-bottom: 24px; }
        .consultant-upload-header { margin-bottom: 20px; }
        .consultant-upload-titlebar { display: flex; justify-content: space-between; align-items: flex-start; gap: 16px; flex-wrap: wrap; }
        .consultant-upload-titlebar .consultant-primary-btn { flex-shrink: 0; }
        .consultant-upload-header h3 { color: var(--text-strong); font-family: 'Inter', sans-serif; font-weight: 500; font-size: 20px; margin: 0 0 6px; }
        .consultant-upload-progress { color: rgba(var(--ink), calc(0.6 * var(--text-k))); font-size: 12px; letter-spacing: 0.1em; text-transform: uppercase; }
        .consultant-warning-inline { color: var(--warn-text); font-weight: 600; }
        .consultant-overwrite-banner { display: flex; align-items: center; gap: 10px; margin-top: 12px; padding: 10px 14px; background: rgba(var(--warn-rgb), 0.08); border: 1px solid rgba(var(--warn-rgb), 0.35); border-radius: 6px; color: var(--warn-text); font-size: 13px; }
        .consultant-overwrite-icon { font-size: 16px; }
        .consultant-upload-actions { display: flex; align-items: center; gap: 16px; margin-bottom: 20px; flex-wrap: wrap; }
        .consultant-included-list { list-style: none; margin: 0; padding: 0; display: grid; grid-template-columns: repeat(auto-fill, minmax(320px, 1fr)); gap: 8px; }
        .consultant-included-item { display: flex; align-items: center; justify-content: space-between; gap: 12px; padding: 10px 14px; border-radius: 8px; border: 1px solid rgba(var(--success-rgb), 0.3); background: rgba(var(--success-rgb), 0.06); min-width: 0; }
        .consultant-included-name { font-family: 'Inter', sans-serif; font-variant-numeric: tabular-nums; font-size: 12px; color: var(--text-strong); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
        .consultant-included-label { font-size: 10px; letter-spacing: 0.12em; text-transform: uppercase; color: rgba(var(--success-rgb), 0.9); white-space: nowrap; flex-shrink: 0; }

        .consultant-generate-panel { display: flex; justify-content: space-between; align-items: center; gap: 20px; background: rgba(var(--accent-rgb), 0.05); border: 1px solid rgba(var(--accent-rgb), 0.2); border-radius: 12px; padding: 20px 24px; margin-bottom: 24px; flex-wrap: wrap; }
        .consultant-generate-msg { color: rgba(var(--ink), calc(0.75 * var(--text-k))); font-size: 13px; flex: 1; }

        .consultant-viewer-block { margin-bottom: 32px; }
        .consultant-viewer-header { margin-bottom: 12px; }
        .consultant-viewer-header h3 { color: var(--text-strong); font-family: 'Inter', sans-serif; font-weight: 500; font-size: 20px; margin: 0 0 4px; }
        .consultant-viewer-sub { color: rgba(var(--ink), calc(0.5 * var(--text-k))); font-size: 11px; letter-spacing: 0.1em; text-transform: uppercase; }

        .consultant-modal-overlay { position: fixed; inset: 0; background: rgba(var(--shadow-rgb), calc(0.6 * var(--shadow-k))); backdrop-filter: blur(4px); display: flex; align-items: center; justify-content: center; z-index: 200; }
        .consultant-modal { background: var(--surface-elev); border: 1px solid rgba(var(--accent-rgb), 0.3); border-radius: 12px; padding: 28px 32px; max-width: 480px; width: 90%; }
        .consultant-modal h3 { color: var(--text-strong); font-family: 'Inter', sans-serif; margin: 0 0 8px; font-size: 22px; font-weight: 500; }
        .consultant-modal p { color: rgba(var(--ink), calc(0.65 * var(--text-k))); font-size: 13px; margin: 0 0 20px; }
        .consultant-modal p code { background: rgba(var(--accent-rgb), 0.15); color: var(--accent-text); padding: 2px 6px; border-radius: 3px; font-size: 11px; font-family: 'Inter', sans-serif; font-variant-numeric: tabular-nums; }
        /* Email dialog: header text and buttons stay put; only the consultant list scrolls. */
        .consultant-modal.email-modal { max-width: 900px; max-height: calc(100vh - 48px); overflow: hidden; display: flex; flex-direction: column; padding: 22px 28px; }
        .consultant-modal.email-modal > * { flex-shrink: 0; }
        .consultant-modal.email-modal > .email-modal-list { flex: 1 1 auto; min-height: 140px; overflow-y: auto; }
        .consultant-modal.email-modal .consultant-modal-actions { margin-top: 4px; }
        .email-modal-list { border: 1px solid rgba(var(--ink), 0.12); border-radius: 10px; overflow: hidden; margin-bottom: 16px; }
        .email-modal-row { display: grid; grid-template-columns: 36px minmax(110px, 1fr) minmax(180px, 1.6fr) minmax(150px, 1.4fr) auto; gap: 12px; align-items: center; padding: 7px 14px; border-top: 1px solid rgba(var(--ink), 0.08); font-size: 12.5px; line-height: 1.45; color: var(--text-strong); }
        .email-modal-row:first-child { border-top: none; }
        .email-modal-head { position: sticky; top: 0; z-index: 1; background: var(--surface-elev); box-shadow: inset 0 -1px 0 rgba(var(--ink), 0.1); padding-top: 9px; padding-bottom: 9px; font-size: 11px; letter-spacing: 0.06em; text-transform: uppercase; font-weight: 700; }
        .email-modal-check { display: flex; align-items: center; justify-content: center; }
        .email-modal-check input { width: 16px; height: 16px; accent-color: var(--accent-a); cursor: pointer; }
        .email-modal-name { font-weight: 600; }
        .email-modal-to { color: rgba(var(--ink), calc(0.75 * var(--text-k))); min-width: 0; }
        .email-modal-addr { display: block; overflow-wrap: anywhere; }
        .email-modal-badge { display: inline-block; margin-left: 8px; padding: 1px 8px; border-radius: 999px; font-size: 10px; font-weight: 700; letter-spacing: 0.06em; text-transform: uppercase; background: rgba(var(--warn-rgb), 0.15); color: var(--warn-text); }
        .email-modal-status { font-size: 12px; color: rgba(var(--ink), calc(0.6 * var(--text-k))); }
        .email-modal-status.is-sending { color: var(--accent-text); }
        .email-modal-status.is-sent { color: var(--success-text); font-weight: 600; }
        .email-modal-status.is-failed { color: var(--danger-text); font-weight: 600; }
        .email-modal-test { background: none; border: 1px solid rgba(var(--ink), 0.15); color: rgba(var(--ink), calc(0.8 * var(--text-k))); border-radius: 6px; padding: 5px 10px; font-family: 'Inter', sans-serif; font-size: 11px; font-weight: 600; cursor: pointer; white-space: nowrap; }
        .email-modal-test:hover:not(:disabled) { border-color: rgba(var(--accent-rgb), 0.5); color: var(--accent-text); }
        .email-modal-test:disabled { opacity: 0.5; cursor: default; }
        .email-modal-warn { background: rgba(var(--warn-rgb), 0.1); border: 1px solid rgba(var(--warn-rgb), 0.3); color: var(--warn-text); border-radius: 8px; padding: 10px 14px; font-size: 12px; margin-bottom: 14px; }
        .email-modal-error { background: rgba(var(--danger-rgb), 0.1); border: 1px solid rgba(var(--danger-rgb), 0.3); color: var(--danger-text); border-radius: 8px; padding: 10px 14px; font-size: 12px; margin-bottom: 14px; }
        .email-modal-testnote { display: flex; flex-direction: column; gap: 2px; background: rgba(var(--accent-rgb), 0.08); border: 1px solid rgba(var(--accent-rgb), 0.3); color: var(--accent-text); border-radius: 8px; padding: 10px 14px; font-size: 12px; margin-bottom: 14px; }
        .email-modal-testnote strong { font-size: 13px; }
        .email-modal-testnote span { color: rgba(var(--ink), calc(0.75 * var(--text-k))); }
        .email-modal-note { font-size: 13px; color: rgba(var(--ink), calc(0.6 * var(--text-k))); margin-bottom: 14px; }
        .consultant-modal-row { display: flex; gap: 12px; align-items: center; margin-bottom: 20px; flex-wrap: wrap; }
        .consultant-modal-row label { color: rgba(var(--ink), calc(0.7 * var(--text-k))); font-size: 12px; letter-spacing: 0.1em; text-transform: uppercase; font-weight: 600; }
        .consultant-modal-row select, .consultant-modal-row input { background: rgba(var(--card-rgb), calc(0.05 * var(--card-k))); color: var(--text-strong); border: 1px solid rgba(var(--ink), 0.15); padding: 8px 12px; border-radius: 6px; font-family: 'Inter', sans-serif; font-size: 13px; }
        .consultant-modal-row select:focus, .consultant-modal-row input:focus { outline: none; border-color: rgba(var(--accent-rgb), 0.6); }
        .consultant-modal-row input[type='number'] { width: 100px; }
        .consultant-modal-actions { display: flex; gap: 12px; justify-content: flex-end; }
        .billing-section { margin-bottom: 48px; }
        .billing-section-heading { font-family: 'Inter', sans-serif; font-size: 24px; font-weight: 500; color: var(--text-strong); margin: 0 0 18px; letter-spacing: -0.01em; display: flex; align-items: baseline; gap: 16px; }
        .billing-section-heading::after { content: ''; flex: 1; height: 1px; background: linear-gradient(90deg, rgba(var(--accent-rgb), 0.4) 0%, transparent 100%); }
        .billing-section-pill { font-family: 'Inter', sans-serif; font-size: 10px; letter-spacing: 0.2em; text-transform: uppercase; color: rgba(var(--accent-rgb), 0.9); font-weight: 500; padding: 3px 10px; background: rgba(var(--accent-rgb), 0.1); border: 1px solid rgba(var(--accent-rgb), 0.25); border-radius: 999px; }
        .billing-section-warning-pill { color: var(--danger-text); background: rgba(var(--danger-rgb), 0.1); border-color: rgba(var(--danger-rgb), 0.3); }
        .billing-card { background: rgba(var(--card-rgb), calc(0.03 * var(--card-k))); border: 1px solid rgba(var(--ink), 0.08); border-radius: 16px; padding: 24px 28px; backdrop-filter: blur(20px); margin-bottom: 16px; }
        .billing-card-title { font-size: 11px; letter-spacing: 0.15em; text-transform: uppercase; color: rgba(var(--ink), calc(0.5 * var(--text-k))); font-weight: 500; margin-bottom: 12px; }
        .billing-metric-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(220px, 1fr)); gap: 16px; }
        .billing-metric-card { background: rgba(var(--card-rgb), calc(0.03 * var(--card-k))); border: 1px solid rgba(var(--ink), 0.08); border-radius: 12px; padding: 20px 22px; backdrop-filter: blur(20px); }
        .billing-metric-card .label { font-size: 10px; letter-spacing: 0.15em; text-transform: uppercase; color: rgba(var(--ink), calc(0.55 * var(--text-k))); font-weight: 500; margin-bottom: 10px; }
        .billing-metric-card .value { font-family: 'Inter', sans-serif; font-size: 26px; font-weight: 500; color: var(--text-strong); letter-spacing: -0.01em; }
        .billing-metric-card .value.money { font-family: 'Inter', sans-serif; font-variant-numeric: tabular-nums; font-weight: 600; color: var(--accent-text); font-size: 22px; }
        .billing-notes { font-size: 12px; color: rgba(var(--ink), calc(0.5 * var(--text-k))); font-style: italic; line-height: 1.6; margin-top: 12px; }
        .billing-notes .note-heading { color: rgba(var(--ink), calc(0.7 * var(--text-k))); font-weight: 500; font-style: normal; margin-bottom: 4px; }
        .billing-verdict { padding: 18px 22px; background: rgba(var(--accent-rgb), 0.07); border-left: 3px solid var(--accent-text); border-radius: 8px; color: rgba(var(--ink), calc(0.85 * var(--text-k))); font-size: 13px; font-style: italic; line-height: 1.6; margin-top: 16px; }
        .billing-warning-banner { padding: 12px 18px; background: rgba(var(--danger-rgb), 0.08); border-left: 3px solid var(--danger-solid); border-radius: 8px; color: var(--danger-text); font-size: 13px; margin-bottom: 16px; }
        .billing-count-callout { font-size: 13px; color: rgba(var(--ink), calc(0.7 * var(--text-k))); margin-bottom: 16px; }
        .billing-count-callout strong { color: var(--accent-text); font-weight: 600; font-family: 'Inter', sans-serif; font-variant-numeric: tabular-nums; }
        .billing-table-wrapper { background: rgba(var(--card-rgb), calc(0.02 * var(--card-k))); border: 1px solid rgba(var(--ink), 0.08); border-radius: 12px; overflow: auto; max-height: 60vh; backdrop-filter: blur(20px); }
        .billing-table { width: 100%; border-collapse: separate; border-spacing: 0; font-size: 13px; color: rgba(var(--ink), calc(0.9 * var(--text-k))); font-family: 'Inter', sans-serif; }
        .billing-table thead th { background: rgba(var(--navy-rgb), 0.95); color: var(--text-strong); font-size: 12px; letter-spacing: 0.06em; text-transform: uppercase; font-weight: 700; text-align: left; padding: 14px 18px; border-bottom: 2px solid rgba(var(--accent-rgb), 0.3); position: sticky; top: 0; z-index: 2; white-space: nowrap; }
        .billing-table tbody tr:hover td { background: rgba(var(--accent-rgb), 0.05); }
        .billing-table td { padding: 11px 18px; border-bottom: 1px dotted rgba(var(--ink), 0.06); vertical-align: middle; }
        .billing-table tbody tr:last-child td { border-bottom: none; }
        .billing-table td.money { font-family: 'Inter', sans-serif; font-variant-numeric: tabular-nums; font-weight: 600; color: var(--accent-text); white-space: nowrap; text-align: right; }
        .billing-table th.col-centered, .billing-table td.col-centered { text-align: center; }
        .billing-table tr.total-row td { font-weight: 600; background: rgba(var(--accent-rgb), 0.08); color: var(--text-strong); }
        .billing-table tr.total-row td.money { color: var(--accent-text); font-weight: 700; }

        /* Report Updates chat */
        .report-updates-section { margin-top: 56px; padding-top: 32px; border-top: 1px solid rgba(var(--ink), 0.08); }
        .report-updates-heading { font-family: 'Inter', sans-serif; font-size: 28px; font-weight: 500; color: var(--text-strong); margin: 0 0 8px; letter-spacing: -0.01em; }
        .report-updates-subheading { font-size: 12px; letter-spacing: 0.1em; color: rgba(var(--ink), calc(0.4 * var(--text-k))); margin-bottom: 24px; }
        .updates-list { display: flex; flex-direction: column; gap: 12px; margin-bottom: 32px; }
        .update-card { background: rgba(var(--card-rgb), calc(0.03 * var(--card-k))); border: 1px solid rgba(var(--ink), 0.08); border-radius: 12px; padding: 18px 22px; backdrop-filter: blur(20px); }
        .update-card-head { display: flex; align-items: baseline; justify-content: space-between; gap: 12px; margin-bottom: 10px; flex-wrap: wrap; }
        .update-name { font-family: 'Inter', sans-serif; font-size: 16px; color: var(--text-strong); font-weight: 500; }
        .update-date { font-size: 11px; letter-spacing: 0.1em; color: rgba(var(--ink), calc(0.4 * var(--text-k))); font-family: 'Inter', sans-serif; }
        .update-comments { font-size: 13px; color: rgba(var(--ink), calc(0.8 * var(--text-k))); line-height: 1.55; margin-bottom: 12px; white-space: pre-wrap; }
        .update-file-row { display: flex; align-items: center; gap: 12px; padding: 10px 14px; background: rgba(var(--accent-rgb), 0.06); border: 1px solid rgba(var(--accent-rgb), 0.15); border-radius: 8px; }
        .update-filename { font-family: 'Inter', sans-serif; font-variant-numeric: tabular-nums; font-size: 12px; color: rgba(var(--ink), calc(0.85 * var(--text-k))); flex: 1; word-break: break-all; }
        .update-filesize { font-size: 11px; color: rgba(var(--ink), calc(0.4 * var(--text-k))); white-space: nowrap; }
        .update-download-btn { display: flex; align-items: center; gap: 6px; padding: 6px 14px; background: rgba(var(--accent-rgb), 0.15); border: 1px solid rgba(var(--accent-rgb), 0.3); border-radius: 8px; color: var(--accent-text); font-size: 12px; font-family: 'Inter', sans-serif; font-weight: 500; cursor: pointer; transition: all 0.15s ease; }
        .update-download-btn:hover { background: rgba(var(--accent-rgb), 0.25); color: var(--text-strong); }

        .upload-form { background: rgba(var(--card-rgb), calc(0.03 * var(--card-k))); border: 1px solid rgba(var(--ink), 0.1); border-radius: 16px; padding: 24px 28px; backdrop-filter: blur(20px); }
        .upload-form-title { font-family: 'Inter', sans-serif; font-size: 18px; color: var(--text-strong); margin: 0 0 18px; font-weight: 500; }
        .upload-form-row { margin-bottom: 16px; }
        .upload-form-row label { display: block; font-size: 11px; letter-spacing: 0.15em; text-transform: uppercase; color: rgba(var(--ink), calc(0.6 * var(--text-k))); margin-bottom: 8px; font-weight: 500; }
        .upload-form-row label .required { color: var(--danger-text); margin-left: 4px; }
        .upload-form-row label .optional { color: rgba(var(--ink), calc(0.35 * var(--text-k))); margin-left: 6px; font-size: 10px; text-transform: none; letter-spacing: 0.05em; }
        .upload-input { width: 100%; padding: 12px 14px; background: rgba(var(--card-rgb), calc(0.04 * var(--card-k))); border: 1px solid rgba(var(--ink), 0.1); border-radius: 10px; color: var(--text-strong); font-size: 14px; font-family: 'Inter', sans-serif; outline: none; transition: all 0.15s ease; }
        .upload-input:focus { border-color: rgba(var(--accent-rgb), 0.5); background: rgba(var(--ink), 0.06); box-shadow: 0 0 0 3px rgba(var(--accent-rgb), 0.1); }
        textarea.upload-input { resize: vertical; min-height: 80px; font-family: 'Inter', sans-serif; }
        .upload-file-row { display: flex; align-items: center; gap: 12px; }
        .upload-file-row input[type="file"] { flex: 1; color: rgba(var(--ink), calc(0.7 * var(--text-k))); font-size: 13px; }
        .upload-file-row input[type="file"]::file-selector-button { padding: 8px 16px; background: rgba(var(--accent-rgb), 0.15); border: 1px solid rgba(var(--accent-rgb), 0.3); border-radius: 8px; color: var(--accent-text); font-size: 12px; font-family: 'Inter', sans-serif; cursor: pointer; margin-right: 12px; }
        .upload-file-row input[type="file"]::file-selector-button:hover { background: rgba(var(--accent-rgb), 0.25); color: var(--text-strong); }
        .upload-submit-btn { padding: 14px 26px; background: linear-gradient(135deg, var(--accent-a) 0%, var(--accent-b) 100%); border: none; border-radius: 10px; color: var(--on-accent); font-size: 14px; font-weight: 500; cursor: pointer; font-family: 'Inter', sans-serif; box-shadow: 0 4px 16px rgba(var(--accent-rgb), 0.25); transition: all 0.2s ease; }
        .upload-submit-btn:hover:not(:disabled) { box-shadow: 0 6px 24px rgba(var(--accent-rgb), 0.45); transform: translateY(-1px); }
        .upload-submit-btn:disabled { opacity: 0.4; cursor: not-allowed; }
        .upload-error { padding: 12px 16px; background: rgba(var(--danger-rgb), 0.1); border: 1px solid rgba(var(--danger-rgb), 0.3); border-radius: 8px; color: var(--danger-text); font-size: 13px; margin-bottom: 16px; }
        .upload-clear-file-btn { background: transparent; border: 1px solid rgba(var(--ink), 0.15); border-radius: 8px; padding: 6px 12px; color: rgba(var(--ink), calc(0.6 * var(--text-k))); font-size: 12px; cursor: pointer; font-family: 'Inter', sans-serif; }
        .upload-clear-file-btn:hover { color: var(--text-strong); border-color: rgba(var(--ink), 0.3); }

        .month-block { margin-bottom: 56px; }
        .month-heading { font-family: 'Inter', sans-serif; font-size: 36px; font-weight: 500; color: var(--text-strong); margin: 0 0 24px; letter-spacing: -0.02em; display: flex; align-items: baseline; gap: 20px; }
        .month-heading::after { content: ''; flex: 1; height: 1px; background: linear-gradient(90deg, rgba(var(--accent-rgb), 0.4) 0%, transparent 100%); }
        .billing-generate-ok { display: flex; align-items: center; justify-content: space-between; gap: 12px; margin: 0 0 16px; padding: 10px 14px; background: rgba(var(--success-rgb), 0.08); border: 1px solid rgba(var(--success-rgb), 0.35); border-radius: 6px; color: var(--success-text); font-size: 13px; }
        .month-count { font-family: 'Inter', sans-serif; font-size: 11px; letter-spacing: 0.2em; text-transform: uppercase; color: rgba(var(--accent-rgb), 0.8); font-weight: 500; }
        .month-included-count { font-family: 'Inter', sans-serif; font-size: 11px; letter-spacing: 0.2em; text-transform: uppercase; color: rgba(var(--success-rgb), 0.9); font-weight: 500; white-space: nowrap; }
        .month-include-bulk { display: flex; gap: 8px; flex-shrink: 0; }
        .include-bulk-btn { padding: 4px 12px; background: rgba(var(--card-rgb), calc(0.04 * var(--card-k))); border: 1px solid rgba(var(--ink), 0.14); border-radius: 6px; color: rgba(var(--ink), calc(0.65 * var(--text-k))); font-family: 'Inter', sans-serif; font-size: 11px; letter-spacing: 0.08em; text-transform: uppercase; cursor: pointer; transition: all 0.15s ease; }
        .include-bulk-btn:hover:not(:disabled) { background: rgba(var(--accent-rgb), 0.16); border-color: rgba(var(--accent-rgb), 0.45); color: var(--text-strong); }
        .include-bulk-btn:disabled { opacity: 0.3; cursor: not-allowed; }

        /* Source-first browse view (All Info): outer = source, inner box = month */
        .source-block { margin-bottom: 64px; }
        .source-heading { font-family: 'Inter', sans-serif; font-size: 36px; font-weight: 500; color: var(--text-strong); margin: 0 0 24px; letter-spacing: -0.02em; display: flex; align-items: baseline; gap: 20px; }
        .source-heading::after { content: ''; flex: 1; height: 1px; background: linear-gradient(90deg, rgba(var(--accent-rgb), 0.4) 0%, transparent 100%); }
        .source-total-count { font-family: 'Inter', sans-serif; font-size: 11px; letter-spacing: 0.2em; text-transform: uppercase; color: rgba(var(--accent-rgb), 0.8); font-weight: 500; }
        .month-subgroup { margin-bottom: 20px; background: rgba(var(--card-rgb), calc(0.02 * var(--card-k))); border: 1px solid rgba(var(--ink), 0.08); border-radius: 16px; overflow: hidden; backdrop-filter: blur(20px); }
        .month-subgroup-heading { padding: 16px 26px; background: rgba(var(--accent-rgb), 0.08); border-bottom: 1px solid rgba(var(--ink), 0.06); display: flex; justify-content: space-between; align-items: center; }
        .month-subgroup-heading h3 { font-family: 'Inter', sans-serif; font-size: 18px; font-weight: 500; color: var(--text-strong); margin: 0; }
        .month-subgroup-count { font-family: 'Inter', sans-serif; font-size: 10px; letter-spacing: 0.15em; text-transform: uppercase; color: rgba(var(--ink), calc(0.5 * var(--text-k))); }

        .system-group { margin-bottom: 24px; background: rgba(var(--card-rgb), calc(0.02 * var(--card-k))); border: 1px solid rgba(var(--ink), 0.08); border-radius: 16px; overflow: hidden; backdrop-filter: blur(20px); }
        .system-name { padding: 18px 28px; background: rgba(var(--accent-rgb), 0.08); border-bottom: 1px solid rgba(var(--ink), 0.06); display: flex; justify-content: space-between; align-items: center; }
        .system-name h3 { font-family: 'Inter', sans-serif; font-size: 20px; font-weight: 500; color: var(--text-strong); margin: 0; }
        .system-count { font-size: 11px; letter-spacing: 0.18em; text-transform: uppercase; color: rgba(var(--accent-rgb), 0.9); font-weight: 500; }
        .file-list { list-style: none; margin: 0; padding: 0; }
        .file-item-wrapper { list-style: none; border-bottom: 1px solid rgba(var(--ink), 0.04); }
        .file-item-wrapper:last-child { border-bottom: none; }
        .file-item { padding: 14px 28px; display: flex; align-items: center; justify-content: space-between; gap: 16px; cursor: pointer; transition: background 0.15s ease; }
        .file-item:hover { background: rgba(var(--accent-rgb), 0.06); }
        .file-item.selected { background: rgba(var(--accent-rgb), 0.14); border-left: 3px solid var(--accent-text); padding-left: 25px; }
        .file-item-name { font-family: 'Inter', sans-serif; font-variant-numeric: tabular-nums; font-size: 13px; color: var(--text-strong); flex: 1; word-break: break-all; }
        .upload-modal-actions { display: flex; justify-content: flex-end; gap: 12px; margin-top: 26px; }
        /* The move dialog reuses .upload-modal; give its contents breathing room. */
        .move-dialog { padding: 30px 34px 28px; }
        .move-dialog .upload-modal-header { padding: 0; margin-bottom: 24px; border-bottom: none; }
        .move-dialog .upload-modal-header { margin-bottom: 22px; }
        /* Absolutely positioned so it reserves NO space in the row: without this
           every row carried a permanent gap for a button that is usually hidden. */
        /* Flex sibling of the row, not a child: nothing can clip it and it
           needs no negative offsets. */
        .move-file-btn { padding: 6px 14px; border-radius: 8px; font-size: 12px; font-family: 'Inter', sans-serif; font-weight: 500; cursor: pointer; white-space: nowrap; background: rgba(var(--card-rgb), calc(0.04 * var(--card-k))); border: 1px solid rgba(var(--ink), 0.16); color: rgba(var(--ink), calc(0.5 * var(--text-k))); transition: all 0.15s ease; }
        .move-file-btn:hover { background: rgba(var(--warn-rgb), 0.12); border-color: rgba(var(--warn-rgb), 0.4); color: var(--warn-text); }
        .move-current, .move-preview { margin-bottom: 16px; }
        .move-field { margin-bottom: 16px; display: flex; flex-direction: column; gap: 6px; }
        .move-row { display: flex; gap: 14px; }
        .move-label-sm { font-size: 11px; letter-spacing: 0.14em; text-transform: uppercase; color: rgba(var(--ink), calc(0.45 * var(--text-k))); margin-bottom: 6px; display: block; }
        .move-filename { display: block; font-family: 'Inter', sans-serif; font-variant-numeric: tabular-nums; font-size: 12px; color: rgba(var(--ink), calc(0.75 * var(--text-k))); background: rgba(var(--card-rgb), calc(0.04 * var(--card-k))); border: 1px solid rgba(var(--ink), 0.1); border-radius: 6px; padding: 10px 12px; word-break: break-all; }
        .move-filename-new { color: var(--success-text); border-color: rgba(var(--success-rgb), 0.35); background: rgba(var(--success-rgb), 0.06); }
        .file-item-actions { display: flex; align-items: center; gap: 16px; flex-shrink: 0; }
        .file-item-meta { font-size: 12px; color: rgba(var(--ink), calc(0.4 * var(--text-k))); white-space: nowrap; }
        .file-item-excluded { font-size: 10px; letter-spacing: 0.15em; font-weight: 700; color: var(--danger-text); background: rgba(var(--danger-rgb), 0.1); border: 1px solid rgba(var(--danger-rgb), 0.3); padding: 2px 8px; border-radius: 3px; text-transform: uppercase; white-space: nowrap; }
        .include-toggle { padding: 6px 14px; border-radius: 8px; font-size: 12px; font-family: 'Inter', sans-serif; font-weight: 500; cursor: pointer; transition: all 0.15s ease; white-space: nowrap; min-width: 96px; }
        .include-toggle.on { background: rgba(var(--success-rgb), 0.16); border: 1px solid rgba(var(--success-rgb), 0.45); color: var(--success-text); }
        .include-toggle.on:hover:not(:disabled) { background: rgba(var(--success-rgb), 0.28); color: var(--text-strong); }
        .include-toggle.off { background: rgba(var(--card-rgb), calc(0.04 * var(--card-k))); border: 1px solid rgba(var(--ink), 0.16); color: rgba(var(--ink), calc(0.5 * var(--text-k))); }
        .include-toggle.off:hover:not(:disabled) { background: rgba(var(--success-rgb), 0.12); border-color: rgba(var(--success-rgb), 0.35); color: var(--success-text); }
        .include-toggle:disabled { opacity: 0.45; cursor: wait; }
        .include-readonly { color: var(--success-text); font-size: 12px; font-weight: 600; white-space: nowrap; cursor: default; }
        .download-btn { display: flex; align-items: center; gap: 6px; padding: 6px 14px; background: rgba(var(--accent-rgb), 0.12); border: 1px solid rgba(var(--accent-rgb), 0.25); border-radius: 8px; color: var(--accent-text); font-size: 12px; font-family: 'Inter', sans-serif; font-weight: 500; cursor: pointer; transition: all 0.15s ease; }
        .download-btn:hover { background: rgba(var(--accent-rgb), 0.22); border-color: rgba(var(--accent-rgb), 0.5); color: var(--text-strong); }
        .download-btn:active { transform: scale(0.96); }

        .empty-state, .loading-state, .error-state { padding: 60px 28px; text-align: center; color: rgba(var(--ink), calc(0.4 * var(--text-k))); font-size: 14px; }
        .error-state { color: var(--danger-text); }

        .content-viewer { margin: 8px 28px 16px; background: rgba(var(--navy-rgb), 0.6); border: 1px solid rgba(var(--accent-rgb), 0.25); border-radius: 12px; overflow: hidden; animation: slideOpen 0.3s cubic-bezier(0.16, 1, 0.3, 1); }
        @keyframes slideOpen { from { opacity: 0; transform: translateY(-8px); max-height: 0; } to { opacity: 1; transform: translateY(0); max-height: 800px; } }
        .content-header { padding: 20px 24px; background: rgba(var(--accent-rgb), 0.1); border-bottom: 1px solid rgba(var(--ink), 0.08); display: flex; align-items: center; justify-content: space-between; gap: 16px; flex-wrap: wrap; }
        .content-header-info h4 { font-family: 'Inter', sans-serif; font-size: 18px; font-weight: 500; color: var(--text-strong); margin: 0 0 6px; word-break: break-all; }
        .content-header-info p { margin: 0; font-size: 11px; color: rgba(var(--ink), calc(0.45 * var(--text-k))); }
        .close-btn { background: rgba(var(--card-rgb), calc(0.05 * var(--card-k))); border: 1px solid rgba(var(--ink), 0.1); border-radius: 8px; padding: 8px 14px; color: rgba(var(--ink), calc(0.7 * var(--text-k))); font-size: 12px; cursor: pointer; }
        .close-btn:hover { background: rgba(var(--ink), 0.1); color: var(--text-strong); }
        .table-scroll { overflow-x: auto; max-height: 600px; overflow-y: auto; }
        table.content-table { width: 100%; border-collapse: collapse; font-size: 12px; }
        table.content-table th { padding: 12px 16px; text-align: left; font-size: 12px; letter-spacing: 0.06em; text-transform: uppercase; color: var(--text-strong); font-weight: 700; background: rgba(var(--shadow-rgb), calc(0.3 * var(--shadow-k))); border-bottom: 1px solid rgba(var(--ink), 0.08); position: sticky; top: 0; white-space: nowrap; }
        table.content-table td { padding: 10px 16px; color: rgba(var(--ink), calc(0.85 * var(--text-k))); border-bottom: 1px solid rgba(var(--ink), 0.04); white-space: nowrap; font-family: 'Inter', sans-serif; font-variant-numeric: tabular-nums; font-size: 12px; }
        .content-footer { padding: 14px 28px; background: rgba(var(--shadow-rgb), calc(0.2 * var(--shadow-k))); border-top: 1px solid rgba(var(--ink), 0.05); font-size: 11px; color: rgba(var(--ink), calc(0.4 * var(--text-k))); text-align: center; }

        .search-results-section { margin-bottom: 40px; }
        .search-results-header { display: flex; justify-content: space-between; align-items: baseline; margin-bottom: 24px; }
        .search-results-title { font-family: 'Inter', sans-serif; font-size: 28px; font-weight: 500; color: var(--text-strong); margin: 0; }
        .search-results-meta { font-size: 12px; letter-spacing: 0.18em; text-transform: uppercase; color: rgba(var(--accent-rgb), 0.8); }
        .search-result-card { margin-bottom: 24px; background: rgba(var(--card-rgb), calc(0.02 * var(--card-k))); border: 1px solid rgba(var(--ink), 0.08); border-radius: 16px; overflow: hidden; }
        .search-file-block { border-top: 1px solid rgba(var(--ink), 0.04); }
        .search-file-block:first-of-type { border-top: none; }
        .search-file-header { padding: 12px 28px; background: rgba(var(--shadow-rgb), calc(0.15 * var(--shadow-k))); display: flex; justify-content: space-between; align-items: center; gap: 12px; flex-wrap: wrap; border-bottom: 1px solid rgba(var(--ink), 0.04); }
        .search-file-name { font-family: 'Inter', sans-serif; font-variant-numeric: tabular-nums; font-size: 12px; color: rgba(var(--ink), calc(0.85 * var(--text-k))); word-break: break-all; }
        .search-file-count { font-size: 10px; letter-spacing: 0.15em; text-transform: uppercase; color: rgba(var(--accent-rgb), 0.9); white-space: nowrap; font-weight: 500; }

        .wave-container { position: absolute; bottom: 0; left: 0; right: 0; height: 60vh; pointer-events: none; z-index: 2; opacity: var(--wave-opacity); }
        .wave { position: absolute; bottom: 0; left: 0; width: 200%; height: 100%; }
        @keyframes waveSlow { from { transform: translateX(0); } to { transform: translateX(-50%); } }
        @keyframes waveMid { from { transform: translateX(-50%); } to { transform: translateX(0); } }
        @keyframes waveFast { from { transform: translateX(0); } to { transform: translateX(-50%); } }
        .wave-1 svg { animation: waveSlow 25s linear infinite; }
        .wave-2 svg { animation: waveMid 18s linear infinite; }
        .wave-3 svg { animation: waveFast 12s linear infinite; }

        @media (max-width: 768px) {
          .header { padding: 24px; }
          .hero { padding: 40px 24px 24px; }
          .tabs-section, .search-bar, .content-section { padding-left: 24px; padding-right: 24px; }
          .search-icon { left: 44px; }
          .search-clear { right: 40px; }
        }
      `}</style>

      <div className="grain" />


      {/* Assistant: floating button and the chat panel on the right. */}
      {authUser?.authenticated && !assistantOpen && (
        <button className={`asst-fab ${authUser.isImpersonating ? 'with-banner' : ''}`} onClick={() => setAssistantOpen(true)}
                aria-label="Open the AI Assistant" title="AI Assistant">
          <span aria-hidden="true">&#10022;</span>
        </button>
      )}
      {authUser?.authenticated && (
        <div className={authUser.isImpersonating ? 'asst-wrap with-banner' : 'asst-wrap'}>
          <AssistantPanel
            open={assistantOpen}
            onClose={() => setAssistantOpen(false)}
            page={activeTab}
            firstName={(authUser.fullName || '').split(' ')[0]}
            fullName={authUser.fullName || ''}
            onNavigate={(a) => {
              const tab = a.page as TabKey;
              if (a.month) {
                if (tab === 'welfare') { setWelfareMonth(a.month); setWelfareData(null); }
                if (tab === 'consultant' || tab === 'consultant-directory') setConsultantSelectedMonth(a.month);
                if (tab === 'billing') {
                  const [mn, yr] = a.month.split(' ');
                  const idx = MONTH_NAMES_LONG.indexOf(mn);
                  if (idx >= 0 && Number(yr)) { setBillingSelectedMonthIdx(idx); setBillingSelectedYear(Number(yr)); }
                }
              }
              if (a.date && (tab === 'support-pending' || tab === 'support-resolved')) setSupportDate(a.date);
              // Master filters, applied like the filter drawer's Apply button.
              if (a.filters && tab === 'master') {
                const next = { ...emptyFilter, ...a.filters } as FilterState;
                setDraftFilters(next); setAppliedFilters(next);
              }
              // Type into the page's search box and run it, like pressing Enter.
              if (typeof a.search === 'string') {
                const q = a.search.trim();
                if (tab === 'master') { setMasterSearchInput(q); setMasterSearch(q); }
                if (tab === 'all-info') {
                  setSearchInput(q);
                  if (q.length >= 2) setSearchQuery(q); else { setSearchQuery(''); setSearchResults(null); setSearchError(null); }
                }
              }
              if (a.sheet && (tab === 'billing' || tab === 'consultant' || tab === 'consultant-directory')) {
                setAssistantSheet({ page: tab, sheet: a.sheet, month: a.month });
              }
              setActiveTab(tab);
            }}
            onDownload={(a) => {
              if (a.kind === 'key' && a.key) handleDownload(a.key, a.filename || a.key.split('/').pop() || 'download');
              else if (a.kind === 'consultant_sheet' && a.month && a.consultant) assistantConsultantSheet(a.month, a.consultant);
              else if (a.kind === 'welfare' && a.month) {
                // Open Welfare on that month; the Excel is saved once its figures have loaded.
                setWelfareMonth(a.month); setWelfareData(null); setActiveTab('welfare'); setPendingWelfareDownload(a.month);
              }
            }}
            onBulkInclude={async (month, included) => {
              // Every non PDF/ZIP file shown under that month on All Records, like Include all / Exclude all.
              // Same calculation as the month block's own Include all button.
              const block = Object.values(grouped).find(g => manifestMonthKey(g.year, g.month) === month);
              if (!block) throw new Error(`no month block for ${month} on All Records`);
              const keys = Object.values(block.systems).flat().filter(f => !isExcludedByExtension(f.filename)).map(f => f.key);
              if (!manifestMonthsLoaded.has(month)) await loadManifest(month);
              const changing = keys.filter(k => isIncluded(month, k) !== included).length;
              await setIncludedBulk(month, keys, included);
              return changing;
            }}
            onChanged={(tool, input, response) => {
              // Refresh only what the change touched, like the page's own
              // buttons. Never clear everything: that briefly showed 0 included.
              if (tool === 'set_file_inclusion') {
                setIncludedByMonth(prev => ({ ...prev, [input.month]: new Set<string>(response?.included || []) }));
                setMasterData(null);
                setMasterSummary(null);
              } else if (tool === 'move_file') {
                const from = detectMonthYear(String(input.sourceKey || '').split('/').pop() || '');
                const months = new Set<string>([`${input.year}-${String(Number(input.month) + 1).padStart(2, '0')}`]);
                if (from) months.add(`${from.year}-${String(from.month + 1).padStart(2, '0')}`);
                months.forEach(m => { loadManifest(m); });
                loadAllFilesData();
                setMasterData(null);
                setMasterSummary(null);
              } else if (tool === 'upload_attachment') {
                if (input.destination === 'all_records') loadAllFilesData();
                else setBillingRefetchTick(t => t + 1);
              } else if (tool === 'grant_welfare_access' || tool === 'revoke_welfare_access') {
                loadWelfareAccess();
              } else if (tool === 'post_billing_message' || tool === 'approve_billing_file' || tool === 'remove_billing_approval' || tool === 'generate_billing_report') {
                setBillingRefetchTick(t => t + 1);
                if (input?.month === billingSelectedMonth) loadUpdates();
              } else if (tool === 'generate_consultant_report') {
                fetchConsultantMonths();
                if (input?.month === consultantSelectedMonth) fetchConsultantReport(input.month);
              }
            }}
          />
        </div>
      )}

      {authUser?.isImpersonating && (
        <div className="imp-banner">
          <span className="imp-banner-dot" />
          <span>
            Acting as <strong>{authUser.email}</strong>
            {' '}&middot; signed in as <strong>{authUser.actualEmail}</strong>
          </span>
          <button className="imp-exit-btn" onClick={stopImpersonation} disabled={impBusy}>
            {impBusy ? 'Exiting...' : 'Exit'}
          </button>
        </div>
      )}

      <header className="header">
        <div className="brand">
          {/* Replace /public/logo.png with your image (square, 128x128 or larger).
              Falls back to the "G" mark if the file is missing. */}
          <div className="brand-mark">
            <img src="/logo.png" alt="Gig Workers Universe" className="brand-logo"
                 onError={(e) => { (e.currentTarget as HTMLImageElement).style.display = 'none'; }} />
            <span className="brand-fallback">G</span>
          </div>
          <span className="brand-text">Gig Workers Universe</span>
        </div>

        {/* Centred against the header itself, not squeezed between the brand and
            the status area, so it stays put whatever their widths are. */}
        <span className="nav-title">GWU INTERNAL DASHBOARD</span>

        <div className="header-meta">
          {/* Doubles as the update indicator: a stale tab is not "operational",
              and this is the one part of the header everyone already looks at. */}
          <span className={`status-dot ${updateAvailable ? 'stale' : ''}`} />
          {updateAvailable ? (
            <button className="status-update-btn" onClick={() => window.location.reload()}
                    title="Reload to load the latest version">
              System Update Required
            </button>
          ) : (
            <span>System Operational</span>
          )}
          <button className="theme-toggle" onClick={toggleTheme}
                  aria-label={theme === 'dark' ? 'Switch to light theme' : 'Switch to dark theme'}
                  title={theme === 'dark' ? 'Light theme' : 'Dark theme'}>
            {theme === 'dark' ? (
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <circle cx="12" cy="12" r="4" />
                <path d="M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M4.93 19.07l1.41-1.41M17.66 6.34l1.41-1.41" />
              </svg>
            ) : (
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z" />
              </svg>
            )}
          </button>
        </div>
      </header>

      {/* The only navigation: grouped sections, then the account card. */}
      <nav className={`section-rail ${authUser?.isImpersonating ? 'with-banner' : ''}`}>
        <SidebarNav
          activeTab={activeTab}
          onSelect={setActiveTab}
          sections={NAV_SECTIONS
            .filter(sec => !sec.staff || canManage)
            .map(sec => ({
              id: sec.id,
              label: sec.label,
              page: sec.page,
              items: sec.items
                .filter(n =>
                  n.paOnly ? !!(authUser?.isPlatformAdmin && !authUser?.isImpersonating)
                  : n.adminOnly ? !!authUser?.isAdmin
                  : n.key === 'welfare' ? (canManage || welfareUnlocked)
                  : (!n.staff || canManage))
                .map(n => ({
                  key: n.key,
                  label: n.label,
                  // Welfare stays locked for a Platform Admin until an admin grants access.
                  locked: n.key === 'welfare' && !welfareUnlocked,
                  countdown: n.key === 'welfare' && welfareAccess?.reason === 'granted'
                    ? formatRemaining(welfareMsLeft) : '',
                  dot: n.key === 'support-pending' ? !!supportIndex?.pending
                     : n.key === 'support-resolved' ? !!supportIndex?.resolved : false,
                })),
            }))
            .filter(sec => sec.items.length > 0)}
        />

        <div className="rail-account">
          {/* Signed-in identity. Sourced from /api/auth/me, which reads the
              verified id token server-side. The ADMIN badge is presentation
              only: every admin route independently enforces requireAdmin(). */}
          {authUser?.authenticated && (
            <div className="user-chip">
              <div className="user-chip-main">
                <span className="user-chip-name">{authUser.fullName}</span>
                {authUser.isAdmin && <span className="user-badge-admin">Admin</span>}
                {!authUser.isAdmin && authUser.isPlatformAdmin && (
                  <span className="user-badge-platform">Platform Admin</span>
                )}
                {!authUser.isAdmin && !authUser.isPlatformAdmin && (
                  <span className="user-badge-member">Member</span>
                )}
              </div>
              <div className="user-chip-email">{authUser.email}</div>
            </div>
          )}
          {/* View as: pick an account and it switches straight away. */}
          {authUser?.isPlatformAdmin && !authUser?.isImpersonating && (
            <select
              className="rail-viewas"
              value=""
              disabled={impBusy || !dirUsers}
              onChange={(e) => { const v = e.target.value; if (v) startImpersonation(v); }}
              title="View the dashboard as another account for up to 1 hour"
            >
              <option value="">{impBusy ? 'Switching...' : dirUsers ? 'View as...' : 'Loading accounts...'}</option>
              {(dirUsers || [])
                .filter(u => u.email !== authUser?.email)
                .map(u => (
                  <option key={u.email} value={u.email}>{u.name} · {u.role}</option>
                ))}
            </select>
          )}
          {(impError || dirError) && <div className="imp-pop-error">{impError || dirError}</div>}
          {authUser?.authenticated && !authUser.isImpersonating && (
            <a className="signout-btn" href="/api/auth/logout" title="Sign out of the dashboard">
              Sign out
            </a>
          )}
          {/* Signing out here would sign out the real account in every tab. */}
          {authUser?.authenticated && authUser.isImpersonating && (
            <span className="signout-btn signout-blocked" aria-disabled="true"
                  title="You're in proxy mode and cannot perform this action. Use Exit in the banner to leave View as.">
              Sign out
            </span>
          )}
        </div>
      </nav>

      <div className={`with-rail ${authUser?.isImpersonating ? 'with-banner' : ''}`}>

      <section className="content-section">
        {/* MONITOR > AI ASSISTANT: every question and answer, by every user.
            Platform Admin only; the server refuses everyone else. */}
        {activeTab === 'ai-monitor' && isRealPa && (() => {
          const fmtDay = (d: string) => new Date(d + 'T12:00:00Z').toLocaleDateString(undefined, { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric', timeZone: 'UTC' });
          const fmtTime = (iso: string) => new Date(iso).toLocaleTimeString('en-US', { timeZone: 'America/New_York', hour: 'numeric', minute: '2-digit', second: '2-digit' }) + ' ET';
          const i = aiDays && aiDate ? aiDays.indexOf(aiDate) : -1;
          const all = aiEntries || [];
          const people = [...new Set(all.map(e => e.user))].sort();
          const text = aiText.trim().toLowerCase();
          const exchanges = all.filter(e => e.kind === 'exchange'
            && (!aiPerson || e.user === aiPerson)
            && (!text || `${e.question} ${e.answer}`.toLowerCase().includes(text)));
          const outcomes = all.filter(e => e.kind === 'outcome');
          // Group by conversation, in the order each conversation started.
          const convs: { id: string; user: string; actingAs: string | null; items: AiLogEntry[] }[] = [];
          for (const e of exchanges) {
            const id = `${e.user}|${e.convId}`;
            let c = convs.find(x => x.id === id);
            if (!c) { c = { id, user: e.user, actingAs: e.actingAs, items: [] }; convs.push(c); }
            c.items.push(e);
          }
          const proposedCount = exchanges.reduce((n, e) => n + (e.proposed?.length || 0), 0);
          const errorCount = exchanges.filter(e => e.error).length;
          const outcomeFor = (e: AiLogEntry, change: string) =>
            outcomes.find(o => o.convId === e.convId && o.user === e.user && o.change === change && o.at >= e.at);
          return (
            <div className="tab-panel">
              <p className="roles-intro">
                Every question asked to the AI assistant and its answer, by every user, with the date and time, what it looked up and
                which changes were confirmed. Only the Platform Admin (PA) can see this page; users never see it.
              </p>
              {aiError && <div className="error-state">Error: {aiError}</div>}
              {aiDays && aiDays.length === 0 && <div className="empty-state">No assistant conversations have been recorded yet.</div>}
              {aiDays && aiDays.length > 0 && aiDate && (
                <>
                  <div className="pam-daybar">
                    <button className="sup-cal-nav" disabled={i >= aiDays.length - 1} onClick={() => setAiDate(aiDays[i + 1])} aria-label="Earlier day">&#8249;</button>
                    <select className="pam-dayselect" value={aiDate} onChange={e => setAiDate(e.target.value)}>
                      {aiDays.map(d => <option key={d} value={d}>{fmtDay(d)}</option>)}
                    </select>
                    <button className="sup-cal-nav" disabled={i <= 0} onClick={() => setAiDate(aiDays[i - 1])} aria-label="Later day">&#8250;</button>
                  </div>
                  <div className="aim-filters">
                    <select className="pam-dayselect" value={aiPerson} onChange={e => setAiPerson(e.target.value)}>
                      <option value="">Everyone</option>
                      {people.map(p => <option key={p} value={p}>{p}</option>)}
                    </select>
                    <input className="aim-search" value={aiText} onChange={e => setAiText(e.target.value)} placeholder="Search questions and answers..." />
                  </div>
                  <div className="sup-stats pam-stats aim-stats">
                    <div className="sup-stat"><div className="sup-stat-label">Questions</div><div className="sup-stat-value">{exchanges.length}</div></div>
                    <div className="sup-stat"><div className="sup-stat-label">People</div><div className="sup-stat-value">{new Set(exchanges.map(e => e.user)).size}</div></div>
                    <div className="sup-stat"><div className="sup-stat-label">Changes proposed</div><div className="sup-stat-value">{proposedCount}</div></div>
                    <div className="sup-stat"><div className="sup-stat-label">Errors</div><div className="sup-stat-value">{errorCount}</div></div>
                  </div>
                  {!aiEntries && <div className="loading-state">Loading conversations...</div>}
                  {aiEntries && convs.length === 0 && <div className="empty-state">No questions match.</div>}
                  {convs.map(c => (
                    <div key={c.id} className="aim-conv">
                      <div className="aim-conv-head">
                        <span><b>{c.user}</b>{c.actingAs ? <span className="aim-viewas"> viewing as {c.actingAs}</span> : null}</span>
                        <span className="aim-conv-meta">{fmtTime(c.items[0].at)} &middot; {c.items.length} question{c.items.length === 1 ? '' : 's'}</span>
                      </div>
                      {c.items.map((e, n) => (
                        <div key={n} className="aim-ex">
                          <div className="aim-ex-meta">{fmtTime(e.at)} &middot; on {ASSISTANT_PAGE_NAMES[e.page || ''] || e.page || 'unknown page'}{typeof e.ms === 'number' ? ` \u00b7 ${(e.ms / 1000).toFixed(1)} s` : ''}</div>
                          <div className="aim-q">{e.question}</div>
                          <div className={`aim-a ${e.error ? 'bad' : ''}`}><AssistantMarkdown text={e.answer || ''} /></div>
                          {e.error && <div className="aim-err">Error: {e.error}</div>}
                          {(e.lookups?.length || e.opened?.length) ? (
                            <div className="asst-trace">
                              {(e.lookups || []).filter(l => !l.startsWith('Opened ')).map((l, j) => <span key={`l${j}`}>{'\u2192'} {l}</span>)}
                              {(e.opened || []).map((l, j) => <span key={`o${j}`}>{'\u2192'} {l}</span>)}
                            </div>
                          ) : null}
                          {(e.proposed || []).map((p, j) => {
                            const o = outcomeFor(e, p);
                            return (
                              <div key={`p${j}`} className="aim-change">
                                <span>{p}</span>
                                <span className={`aim-badge ${o?.result || 'open'}`}>{o ? o.result : 'not confirmed'}</span>
                                {o?.result === 'failed' && o.detail ? <span className="aim-err">{o.detail}</span> : null}
                              </div>
                            );
                          })}
                        </div>
                      ))}
                    </div>
                  ))}
                </>
              )}
            </div>
          );
        })()}

        {/* PA MONITOR: what the Platform Admin did while using View as. */}
        {activeTab === 'pa-monitor' && authUser?.isAdmin && (() => {
          const fmtDay = (d: string) => new Date(d + 'T12:00:00Z').toLocaleDateString(undefined, { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric', timeZone: 'UTC' });
          const fmtTime = (iso: string) => new Date(iso).toLocaleTimeString('en-US', { timeZone: 'America/New_York', hour: 'numeric', minute: '2-digit', second: '2-digit' }) + ' ET';
          const i = paDays && paDate ? paDays.indexOf(paDate) : -1;
          const ev = paEvents || [];
          const sessions = ev.filter(e => e.action === 'Started View as').length;
          const accounts = new Set(ev.map(e => e.actingAs)).size;
          const actions = ev.filter(e => e.action !== 'Started View as' && e.action !== 'Ended View as').length;
          return (
            <div className="tab-panel">
              <p className="roles-intro">
                Activity of the Platform Admin (PA) while using View as: whose account was used, when, and what was done in it,
                including Welfare access grants, billing chat messages and searches.
              </p>
              {paError && <div className="error-state">Error: {paError}</div>}
              {paDays && paDays.length === 0 && <div className="empty-state">No View as activity has been recorded yet.</div>}
              {paDays && paDays.length > 0 && paDate && (
                <>
                  <div className="pam-daybar">
                    <button className="sup-cal-nav" disabled={i >= paDays.length - 1} onClick={() => setPaDate(paDays[i + 1])} aria-label="Earlier day">&#8249;</button>
                    <select className="pam-dayselect" value={paDate} onChange={e => setPaDate(e.target.value)}>
                      {paDays.map(d => <option key={d} value={d}>{fmtDay(d)}</option>)}
                    </select>
                    <button className="sup-cal-nav" disabled={i <= 0} onClick={() => setPaDate(paDays[i - 1])} aria-label="Later day">&#8250;</button>
                  </div>
                  <div className="sup-stats pam-stats">
                    <div className="sup-stat"><div className="sup-stat-label">View as sessions</div><div className="sup-stat-value">{sessions}</div></div>
                    <div className="sup-stat"><div className="sup-stat-label">Accounts viewed</div><div className="sup-stat-value">{accounts}</div></div>
                    <div className="sup-stat"><div className="sup-stat-label">Actions taken</div><div className="sup-stat-value">{actions}</div></div>
                  </div>
                  {!paEvents && <div className="loading-state">Loading activity...</div>}
                  {paEvents && (
                    <div className="master-table-wrapper">
                      <table className="master-table roles-table pam-table">
                        <thead>
                          <tr><th>Time</th><th>Platform Admin</th><th>Viewing as</th><th>Activity</th><th>Details</th></tr>
                        </thead>
                        <tbody>
                          {ev.map((e, n) => (
                            <tr key={n} className={`${e.action.endsWith('View as') ? 'pam-session' : ''} ${e.inferred ? 'pam-inferred' : ''}`}>
                              <td>{fmtTime(e.at)}</td>
                              <td className="roles-left">{e.actor}</td>
                              <td className="roles-left">{e.actingAs}</td>
                              <td className="roles-left"><b>{e.action}</b></td>
                              <td className="roles-left pam-detail">{e.detail}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}
                </>
              )}
            </div>
          );
        })()}

        {/* SUPPORT: daily AI summaries, split into Pending (STATUS_FLAG OPEN) and
            Resolved (CLOSED). Text is shown exactly as the Apps Script wrote it. */}
        {supportPage && (() => {
          const items = (supportReport?.items || [])
            .map((it, i) => ({ ...it, n: i + 1 }))
            .filter(it => (supportPage === 'pending' ? it.isOpen : !it.isOpen));
          return (
            <div className="tab-panel">
              <div className="sup-top">
                <SupportCalendar
                  days={supportIndex?.days || []}
                  selected={supportDate}
                  page={supportPage}
                  onSelect={setSupportDate}
                  isUnseen={(d) => !!supportIndex && !!supportIndex.since && d >= supportIndex.since
                    && !supportIndex.viewed[supportPage].includes(d)}
                />
                <div className="sup-dayinfo">
                  <div className="sup-dayinfo-desc">Support emails sent to support@gigworkersuniverse.com, summarized by AI</div>
                  <div className="sup-dayinfo-title">{supportReport?.dayLabel || supportDate || ''}</div>
                  {supportReport && (() => {
                    // The server sends the day before's figures with the report.
                    const prev = supportReport.previous || null;
                    return (
                      <div className="sup-stats">
                        {/* Pending shows unresolved emails, Resolved shows resolved ones. */}
                        <SupportStat
                          label={supportPage === 'pending' ? 'Unresolved emails' : 'Resolved emails'}
                          value={supportReport.items.filter(it => (supportPage === 'pending' ? it.isOpen : !it.isOpen)).length}
                          prev={prev ? (supportPage === 'pending' ? prev.pending : prev.resolved) : null}
                          higherIsBetter={supportPage === 'resolved'} />
                        <SupportStat label="Total messages" value={supportReport.totalMessages}
                          prev={prev ? prev.totalMessages : null} />
                        <div className="sup-stat">
                          <div className="sup-stat-label">Busiest hour</div>
                          <div className="sup-stat-value sup-stat-hour">{supportReport.busiest}</div>
                          <span className="sup-stat-trend flat">Most messages received</span>
                        </div>
                      </div>
                    );
                  })()}
                </div>
              </div>

              {!supportIndex && <div className="loading-state">Loading support summaries...</div>}
              {supportIndex && supportIndex.days.length === 0 && (
                <div className="empty-state">No support summaries yet.</div>
              )}
              {supportLoading && <div className="loading-state">Loading summary...</div>}
              {supportError && <div className="error-state">Error: {supportError}</div>}
              {!supportLoading && !supportError && supportReport && items.length === 0 && (
                <div className="empty-state">
                  {supportReport.items.length === 0 ? 'No support emails for this day.'
                    : supportPage === 'pending' ? 'No pending cases on this day.' : 'No resolved cases on this day.'}
                </div>
              )}
              {!supportLoading && !supportError && items.map(it => {
                const text = it.summary.replace(/^\s*STATUS_FLAG:.*$/im, '').trim();
                const at = text.search(/Current status:/i);
                // "Core issue" (up to the first blank line) is shown larger. Text is unchanged.
                const coreEnd = /^Core issue:/i.test(text) ? text.indexOf('\n\n') : -1;
                const coreLen = coreEnd > 0 && (at < 0 || coreEnd < at) ? coreEnd : 0;
                return (
                  <div key={it.n} className={`sup-card ${it.isOpen ? 'open' : 'closed'}`}>
                    <div className="sup-card-head">
                      <span>{it.subject}</span>
                      <span className="sup-card-count">{it.msgCount} {it.msgCount === 1 ? 'Message' : 'Messages'}</span>
                    </div>
                    <div className="sup-card-body">
                      {coreLen > 0 && <span className="sup-core">{text.slice(0, coreLen)}</span>}
                      {/* The core block already ends its line, so skip one newline after it. */}
                      {at >= 0 ? text.slice(coreLen ? coreLen + 1 : 0, at) : text.slice(coreLen ? coreLen + 1 : 0)}
                      {at >= 0 && <span className="sup-status">{text.slice(at)}</span>}
                    </div>
                  </div>
                );
              })}
            </div>
          );
        })()}

        {/* OTHER APPS: links to other Gig Workers Universe apps, for everyone. */}
        {activeTab === 'other-apps' && (
          <div className="tab-panel">
            <div className="apps-heading">
              <img src="/logo.png" alt="" className="apps-heading-logo"
                   onError={(e) => { (e.currentTarget as HTMLImageElement).style.display = 'none'; }} />
              <span>Links to other apps operated by Gig Workers Universe</span>
            </div>
            <div className="apps-grid">
              {OTHER_APPS.map(app => (
                <a key={app.url} className="app-card" href={app.url} target="_blank" rel="noopener noreferrer">
                  <div className="app-card-top">
                    <AppIcon url={app.url} name={app.name} />
                    <span className="app-card-name">{app.name}</span>
                  </div>
                  <p className="app-card-desc">{app.description}</p>
                  <span className="app-card-url">{new URL(app.url).host} &#8599;</span>
                </a>
              ))}
            </div>
          </div>
        )}

        {/* UNCLASSIFIED FILES: .pdf and .zip, for everyone.
            /api/files leaves them out for Members and /api/download refuses them. */}
        {activeTab === 'unclassified' && authUser?.authenticated && (() => {
          const files = allFilesRaw
            .filter((f) => isExcludedByExtension(f.filename))
            .sort((a, b) => (b.lastModified || '').localeCompare(a.lastModified || ''));
          return (
            <div className="tab-panel">
              <p className="tab-intro">
                Find PDF and ZIP files received from carriers (primarily Jackie) here. These files are never used in Master, Welfare or other reports in the dashboard.
              </p>
              {loading && <div className="loading-state">Loading files...</div>}
              {error && <div className="error-state">Error: {error}</div>}
              {!loading && !error && files.length === 0 && (
                <div className="empty-state">No PDF or ZIP files.</div>
              )}
              {!loading && !error && files.length > 0 && (
                <div className="master-table-wrapper">
                  <table className="master-table roles-table">
                    <thead>
                      <tr><th>File</th><th>Carrier</th><th>Month</th><th>Size</th><th>Received</th><th></th></tr>
                    </thead>
                    <tbody>
                      {files.map((f) => {
                        const sys = (f.key.match(/^carrier=([^/]+)\//) || [])[1] || 'unknown';
                        const d = detectMonthYear(f.filename);
                        return (
                          <tr key={f.key}>
                            <td className="roles-left">{f.filename}</td>
                            <td>{prettifySystemName(sys)}</td>
                            <td>{d ? monthLabel(d.year, d.month) : ''}</td>
                            <td>{formatBytes(f.size)}</td>
                            <td>{f.lastModified ? new Date(f.lastModified).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' }) : ''}</td>
                            <td><button className="signout-btn" onClick={() => handleDownload(f.key, f.filename)}>Download</button></td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          );
        })()}

        {/* ALL RECORDS TAB (formerly All Info) */}
        {activeTab === 'all-info' && (
          <>
            <p className="tab-intro">
              Search all member records since February 2026, from all unfiltered files sent from all sources (carriers, uploads by GWU members, Jackie SFTP).
            </p>
            <div className="search-bar records-search-bar">
              <label className="master-search-label records-search-label" htmlFor="records-search-member">Search Member</label>
              <div className="search-wrapper">
                <svg className="search-icon" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                  <circle cx="11" cy="11" r="8" />
                  <line x1="21" y1="21" x2="16.65" y2="16.65" />
                </svg>
                <input
                  id="records-search-member"
                  className="search-input"
                  type="text"
                  placeholder="Search member by name (first, last, or full name)..."
                  value={searchInput}
                  onChange={(e) => setSearchInput(e.target.value)}
                  onKeyDown={(e) => { if (e.key === 'Enter') triggerAllInfoSearch(); }}
                />
                {searchInput && (
                  <button className="search-clear" onClick={() => { setSearchInput(''); setSearchQuery(''); setSearchResults(null); }}>Clear</button>
                )}
              </div>
              <button className="search-btn" onClick={triggerAllInfoSearch}>Search</button>
              {/* Admin only. /api/master/upload enforces requireAdmin server-side;
                  hiding it keeps members from seeing a control that would 403.
                  Replaces the old "access only to admin - Andrew" note, which was
                  documentation rather than an actual restriction. */}
              {canManage && (
                <div className="upload-files-wrap">
                  <button className="upload-files-btn" onClick={openUploadModal}>
                    Upload Files
                  </button>
                </div>
              )}
            </div>

            {includeError && (
              <div className="consultant-error">
                {includeError}
                <button className="consultant-error-dismiss" onClick={() => setIncludeError('')}>Dismiss</button>
              </div>
            )}

            {/* SEARCH RESULTS in All Info */}
            {searchQuery && (
              <div className="search-results-section">
                <div className="search-results-header">
                  <h2 className="search-results-title">Search results for &ldquo;{searchQuery}&rdquo;</h2>
                  {searchResults && (
                    <span className="search-results-meta">
                      {searchResults.totalMatches} match{searchResults.totalMatches !== 1 ? 'es' : ''} in {searchResults.filesWithMatches} of {searchResults.filesScanned} files
                    </span>
                  )}
                </div>

                {searching && <div className="search-result-card"><div className="loading-state">Searching all files...</div></div>}
                {searchError && <div className="search-result-card"><div className="error-state">Error: {searchError}</div></div>}
                {!searching && !searchError && searchResults && searchResults.results.length === 0 && (
                  <div className="search-result-card"><div className="empty-state">No matches found.</div></div>
                )}

                {!searching && !searchError && searchResults && searchResults.results.length > 0 && (() => {
                  type GroupedSearch = { [monthKey: string]: { label: string; systems: { [system: string]: SearchMatch[] }; }; };
                  const groupedResults: GroupedSearch = {};
                  for (const r of searchResults.results) {
                    const detected = detectMonthYear(r.filename);
                    let mKey: string, label: string;
                    if (detected) {
                      mKey = monthKey(detected.year, detected.month);
                      label = monthLabel(detected.year, detected.month);
                    } else {
                      mKey = 'unknown';
                      label = 'Date Unknown';
                    }
                    if (!groupedResults[mKey]) groupedResults[mKey] = { label, systems: {} };
                    if (!groupedResults[mKey].systems[r.system]) groupedResults[mKey].systems[r.system] = [];
                    groupedResults[mKey].systems[r.system].push(r);
                  }
                  const monthOrder = Object.keys(groupedResults).sort((a, b) => {
                    if (a === 'unknown') return 1;
                    if (b === 'unknown') return -1;
                    return b.localeCompare(a);
                  });
                  const buildSearchTerms = (q: string): string[] => {
                    const words = q.trim().split(/\s+/).filter(w => w.length > 0);
                    if (words.length === 1) return words;
                    return [...words, words.join(' ')];
                  };
                  const highlightTerms = buildSearchTerms(searchQuery);

                  return monthOrder.map((mKey) => {
                    const monthBlock = groupedResults[mKey];
                    const totalInMonth = Object.values(monthBlock.systems).reduce((sum, arr) => sum + arr.reduce((s, r) => s + r.rows.length, 0), 0);
                    return (
                      <div key={mKey} className="month-block">
                        <h2 className="month-heading">
                          {monthBlock.label}
                          <span className="month-count">{totalInMonth} match{totalInMonth !== 1 ? 'es' : ''}</span>
                        </h2>
                        {Object.keys(monthBlock.systems).sort().map((system) => {
                          const filesForSystem = monthBlock.systems[system];
                          const totalInSystem = filesForSystem.reduce((s, r) => s + r.rows.length, 0);
                          return (
                            <div key={system} className="system-group">
                              <div className="system-name">
                                <h3>{prettifySystemName(system)}</h3>
                                <span className="system-count">{totalInSystem} match{totalInSystem !== 1 ? 'es' : ''} across {filesForSystem.length} file{filesForSystem.length !== 1 ? 's' : ''}</span>
                              </div>
                              {filesForSystem.map((result) => (
                                <div key={result.fileKey} className="search-file-block">
                                  <div className="search-file-header">
                                    <span className="search-file-name">{result.filename}</span>
                                    <span className="search-file-count">{result.rows.length} match{result.rows.length !== 1 ? 'es' : ''}</span>
                                  </div>
                                  <div className="table-scroll">
                                    <table className="content-table">
                                      <thead>
                                        <tr>{result.headers.map((h, i) => (<th key={i}>{h || `Column ${i + 1}`}</th>))}</tr>
                                      </thead>
                                      <tbody>
                                        {result.rows.map((row, i) => (
                                          <tr key={i}>
                                            {result.headers.map((_, j) => {
                                              const cellValue = row[j] || '';
                                              const isNameColumn = result.matchedColumnIndices.includes(j);
                                              return (<td key={j}>{isNameColumn ? highlight(cellValue, highlightTerms) : cellValue}</td>);
                                            })}
                                          </tr>
                                        ))}
                                      </tbody>
                                    </table>
                                  </div>
                                </div>
                              ))}
                            </div>
                          );
                        })}
                      </div>
                    );
                  });
                })()}
              </div>
            )}

            {/* BROWSE VIEW (no search) */}
            {!searchQuery && (
              <>
                {loading && <div className="system-group"><div className="loading-state">Loading files...</div></div>}
                {error && <div className="system-group"><div className="error-state">Error: {error}</div></div>}
                {!loading && !error && sortedMonthKeys.length === 0 && (
                  <div className="system-group"><div className="empty-state">No files uploaded yet.</div></div>
                )}
                {!loading && !error && sortedMonthKeys.map((mKey) => {
                  const monthBlock = grouped[mKey];
                  const fileCount = Object.values(monthBlock.systems).reduce((sum, files) => sum + files.length, 0);
                  // Calendar month key for the inclusion manifest (monthBlock.month is zero-based).
                  const mfMonth = manifestMonthKey(monthBlock.year, monthBlock.month);
                  // .pdf/.zip can never contribute to either calculation, so they are
                  // not offered to the bulk actions and don't count toward "all included".
                  const includableFiles = Object.values(monthBlock.systems).flat().filter((f) => !isExcludedByExtension(f.filename));
                  const monthFileKeys = includableFiles.map((f) => f.key);
                  const allMonthKeys = Object.values(monthBlock.systems).flat().map((f) => f.key);
                  // Eligible count drives "Include all"; the all-files count drives the
                  // badge and "Exclude all", so a stray included .pdf is visible and clearable.
                  const nIncludedEligible = monthFileKeys.filter((k) => isIncluded(mfMonth, k)).length;
                  const nIncluded = allMonthKeys.filter((k) => isIncluded(mfMonth, k)).length;
                  const nIncludable = monthFileKeys.length;
                  return (
                    <div key={mKey} className="month-block">
                      <h2 className="month-heading">
                        {monthBlock.label}
                        <span className="month-count">{fileCount} file{fileCount !== 1 ? 's' : ''}</span>
                        <span className="month-included-count" title="Files counted in Master Dashboard and Consultant Report">
                          {nIncluded} included
                        </span>
                        {/* Changing what counts is for Admin and Platform Admin only
                            (the server refuses everyone else too). */}
                        {canManage && <span className="month-include-bulk">
                          <button
                            className="include-bulk-btn"
                            onClick={() => setIncludedBulk(mfMonth, monthFileKeys, true)}
                            disabled={nIncludable === 0 || nIncludedEligible === nIncludable}
                            title={`Include all ${nIncludable} eligible file${nIncludable !== 1 ? 's' : ''} in ${monthBlock.label}`}
                          >
                            Include all
                          </button>
                          <button
                            className="include-bulk-btn"
                            onClick={() => setIncludedBulk(mfMonth, allMonthKeys, false)}
                            disabled={nIncluded === 0}
                            title={`Exclude all files in ${monthBlock.label}`}
                          >
                            Exclude all
                          </button>
                        </span>}
                      </h2>
                      {Object.keys(monthBlock.systems).sort((a, b) => {
                        // Sort in canonical order; unknown/unclassified last
                        const aIdx = CANONICAL_FILES.indexOf(a);
                        const bIdx = CANONICAL_FILES.indexOf(b);
                        if (aIdx === -1 && bIdx === -1) return a.localeCompare(b);
                        if (aIdx === -1) return 1;
                        if (bIdx === -1) return -1;
                        return aIdx - bIdx;
                      }).map((system) => (
                        <div key={system} className="system-group">
                          <div className="system-name">
                            <h3>{system === 'unknown' ? 'Unclassified' : system}</h3>
                            <span className="system-count">{monthBlock.systems[system].length} file{monthBlock.systems[system].length !== 1 ? 's' : ''}</span>
                          </div>
                          <ul className="file-list">
                            {monthBlock.systems[system].map((file) => (
                              <li key={file.key} className="file-item-wrapper">
                                <div
                                  className={`file-item ${selectedFile?.key === file.key ? 'selected' : ''}`}
                                  onClick={() => {
                                    if (selectedFile?.key === file.key) { setSelectedFile(null); setFileContent(null); }
                                    else { loadFileContent(file); }
                                  }}
                                >
                                  <span className="file-item-name">{file.filename}</span>
                                  <div className="file-item-actions">
                                    {isExcludedByExtension(file.filename) && (
                                      <span className="file-item-excluded" title="Excluded from Master Dashboard analysis">EXCLUDED</span>
                                    )}
                                    {/* Auto-excluded types (.pdf/.zip) get no Include button: they
                                        can never contribute to either calculation. The button still
                                        renders if such a file is somehow already in the manifest, so
                                        it can be removed rather than being stuck. */}
                                    {/* Members see which files count, but cannot change it. */}
                                    {!canManage && isIncluded(mfMonth, file.key) && (
                                      <span className="include-readonly" title="Only Admin and Platform Admin can change which files are included">
                                        {'\u2713 Included'}
                                      </span>
                                    )}
                                    {canManage && (!isExcludedByExtension(file.filename) || isIncluded(mfMonth, file.key)) && (
                                      <button
                                        className={`include-toggle ${isIncluded(mfMonth, file.key) ? 'on' : 'off'}`}
                                        onClick={(e) => { e.stopPropagation(); toggleIncluded(mfMonth, file.key, !isIncluded(mfMonth, file.key)); }}
                                        disabled={!!includeSaving[file.key] || !manifestMonthsLoaded.has(mfMonth)}
                                        title={
                                          isIncluded(mfMonth, file.key)
                                            ? `Included in ${monthBlock.label} calculations. Click to exclude.`
                                            : `Not counted anywhere. Click to include in ${monthBlock.label} calculations.`
                                        }
                                      >
                                        {includeSaving[file.key]
                                          ? '...'
                                          : isIncluded(mfMonth, file.key) ? '✓ Included' : 'Include'}
                                      </button>
                                    )}
                                    {canManage && (
                                      <button
                                        className="move-file-btn"
                                        onClick={(e) => { e.stopPropagation(); openMoveDialog(file); }}
                                        title="Reclassify this file to a different carrier or month"
                                      >
                                        Move
                                      </button>
                                    )}
                                    <span className="file-item-meta">{formatBytes(file.size)} · {formatDate(file.lastModified)}</span>
                                    <button
                                      className="download-btn"
                                      onClick={(e) => { e.stopPropagation(); handleDownload(file.key, file.filename); }}
                                      title="Download this file"
                                    >
                                      <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                                        <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
                                        <polyline points="7 10 12 15 17 10" />
                                        <line x1="12" y1="15" x2="12" y2="3" />
                                      </svg>
                                      Download
                                    </button>
                                  </div>
                                </div>
                                {selectedFile?.key === file.key && (
                                  <div className="content-viewer">
                                    <div className="content-header">
                                      <div className="content-header-info">
                                        <h4>{file.filename}</h4>
                                        <p>
                                          {fileContent?.sheetName ? `Sheet: ${fileContent.sheetName} · ` : ''}
                                          {fileContent ? `${fileContent.totalRows.toLocaleString()} rows · ${fileContent.headers.length} columns` : ''}
                                        </p>
                                      </div>
                                      <button className="close-btn" onClick={(e) => { e.stopPropagation(); setSelectedFile(null); setFileContent(null); }}>Close</button>
                                    </div>
                                    {contentLoading && <div className="loading-state">Loading file contents...</div>}
                                    {contentError && <div className="error-state">Error: {contentError}</div>}
                                    {fileContent && (
                                      <>
                                        <div className="table-scroll">
                                          <table className="content-table">
                                            <thead><tr>{fileContent.headers.map((h, i) => (<th key={i}>{h || `Column ${i + 1}`}</th>))}</tr></thead>
                                            <tbody>
                                              {fileContent.rows.map((row, i) => (
                                                <tr key={i}>{fileContent.headers.map((_, j) => (<td key={j}>{row[j] ?? ''}</td>))}</tr>
                                              ))}
                                            </tbody>
                                          </table>
                                        </div>
                                        {fileContent.rows.length < fileContent.totalRows && (
                                          <div className="content-footer">Showing first {fileContent.rows.length.toLocaleString()} of {fileContent.totalRows.toLocaleString()} rows</div>
                                        )}
                                      </>
                                    )}
                                  </div>
                                )}
                              </li>
                            ))}
                          </ul>
                        </div>
                      ))}
                    </div>
                  );
                })}
              </>
            )}
          </>
        )}

        {/* MASTER DASHBOARD TAB */}
        {activeTab === 'master' && (
          <>
            <p className="tab-intro">
              Search and filter Member, Group and Consultant records here.
            </p>
            <div className="search-bar master-form-wrap">
              <form className="master-form" onSubmit={(e) => { e.preventDefault(); triggerMasterSearch(); }}>
                <div className="master-form-row">
                  <div className="master-search-field">
                    <label className="master-search-label" htmlFor="master-search-member">Search Member</label>
                    <div className="search-wrapper">
                      <svg className="search-icon" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                      <circle cx="11" cy="11" r="8" />
                      <line x1="21" y1="21" x2="16.65" y2="16.65" />
                    </svg>
                      <input
                        id="master-search-member"
                        className="search-input"
                        type="text"
                        placeholder="First, last, or full name..."
                        value={masterSearchInput}
                        onChange={(e) => setMasterSearchInput(e.target.value)}
                      />
                      {masterSearchInput && (
                        <button type="button" className="search-clear" onClick={() => { setMasterSearchInput(''); setMasterSearch(''); }}>Clear</button>
                      )}
                    </div>
                  </div>
                  <div className="master-search-field">
                    <label className="master-search-label" htmlFor="master-search-group">Search Group</label>
                    <div className="search-wrapper">
                      <svg className="search-icon" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                      <circle cx="11" cy="11" r="8" />
                      <line x1="21" y1="21" x2="16.65" y2="16.65" />
                    </svg>
                      <input
                        id="master-search-group"
                        className="search-input"
                        type="text"
                        placeholder="Group name..."
                        value={draftFilters.group}
                        onChange={(e) => setDraftFilters({ ...draftFilters, group: e.target.value })}
                      />
                      {draftFilters.group && (
                        <button type="button" className="search-clear" onClick={() => { setDraftFilters({ ...draftFilters, group: '' }); setAppliedFilters({ ...appliedFilters, group: '' }); }}>Clear</button>
                      )}
                    </div>
                  </div>
                </div>

                <div className="master-adv-toggle" role="button" tabIndex={0} aria-expanded={filterDrawerOpen}
                     onClick={() => setFilterDrawerOpen(o => !o)}
                     onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); setFilterDrawerOpen(o => !o); } }}>
                  <span className="master-adv-title">
                    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                      <polygon points="22 3 2 3 10 12.46 10 19 14 21 14 12.46 22 3" />
                    </svg>
                    Additional Search{additionalFilterCount > 0 ? ` (${additionalFilterCount} active)` : ''}
                  </span>
                  <span className="master-adv-chevron" aria-hidden="true"><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">{filterDrawerOpen ? <path d="M6 15l6-6 6 6" /> : <path d="M6 9l6 6 6-6" />}</svg></span>
                </div>
                {filterDrawerOpen && (
                  <div className="master-adv-body">
            <div className="filter-row">
              <label className="filter-label">Plan Name</label>
              <input
                className="filter-input"
                type="text"
                placeholder="Contains..."
                value={draftFilters.planName}
                onChange={(e) => setDraftFilters({ ...draftFilters, planName: e.target.value })}
              />
            </div>

            <div className="filter-row">
              <label className="filter-label">Anthem ID</label>
              <input
                className="filter-input"
                type="text"
                placeholder="Contains..."
                value={draftFilters.anthemId}
                onChange={(e) => setDraftFilters({ ...draftFilters, anthemId: e.target.value })}
              />
            </div>

            <div className="filter-row">
              <label className="filter-label">Payment</label>
              <div className="filter-payment-row">
                <div className="filter-payment-cell">
                  <span className="filter-payment-op">&gt;</span>
                  <input
                    className="filter-input filter-input-num"
                    type="number"
                    placeholder="Min"
                    value={draftFilters.payment.gt}
                    onChange={(e) => setDraftFilters({ ...draftFilters, payment: { ...draftFilters.payment, gt: e.target.value } })}
                  />
                </div>
                <div className="filter-payment-cell">
                  <span className="filter-payment-op">&lt;</span>
                  <input
                    className="filter-input filter-input-num"
                    type="number"
                    placeholder="Max"
                    value={draftFilters.payment.lt}
                    onChange={(e) => setDraftFilters({ ...draftFilters, payment: { ...draftFilters.payment, lt: e.target.value } })}
                  />
                </div>
                <div className="filter-payment-cell">
                  <span className="filter-payment-op">=</span>
                  <input
                    className="filter-input filter-input-num"
                    type="number"
                    placeholder="Exact"
                    value={draftFilters.payment.eq}
                    onChange={(e) => setDraftFilters({ ...draftFilters, payment: { ...draftFilters.payment, eq: e.target.value } })}
                  />
                </div>
              </div>
              <span className="filter-hint">Tip: &ldquo;=&rdquo; overrides the range filters when set.</span>
            </div>

            <div className="filter-row">
              <label className="filter-label">City</label>
              <input
                className="filter-input"
                type="text"
                placeholder="Contains..."
                value={draftFilters.city}
                onChange={(e) => setDraftFilters({ ...draftFilters, city: e.target.value })}
              />
            </div>

            <div className="filter-row">
              <label className="filter-label">State</label>
              <select
                className="filter-input"
                value={draftFilters.state}
                onChange={(e) => setDraftFilters({ ...draftFilters, state: e.target.value })}
              >
                <option value="">All states</option>
                {US_STATES.map(s => <option key={s} value={s}>{s}</option>)}
              </select>
            </div>

            <div className="filter-row">
              <label className="filter-label">Address 1</label>
              <input
                className="filter-input"
                type="text"
                placeholder="Contains..."
                value={draftFilters.address1}
                onChange={(e) => setDraftFilters({ ...draftFilters, address1: e.target.value })}
              />
            </div>

            <div className="filter-row">
              <label className="filter-label">Address 2</label>
              <input
                className="filter-input"
                type="text"
                placeholder="Contains..."
                value={draftFilters.address2}
                onChange={(e) => setDraftFilters({ ...draftFilters, address2: e.target.value })}
              />
            </div>

            <div className="filter-row">
              <label className="filter-label">Email</label>
              <input
                className="filter-input"
                type="text"
                placeholder="Contains..."
                value={draftFilters.email}
                onChange={(e) => setDraftFilters({ ...draftFilters, email: e.target.value })}
              />
            </div>

            <div className="filter-row">
              <label className="filter-label">Phone</label>
              <input
                className="filter-input"
                type="tel"
                inputMode="numeric"
                pattern="[0-9]*"
                placeholder="Numbers only..."
                value={draftFilters.phone}
                onChange={(e) => setDraftFilters({ ...draftFilters, phone: e.target.value.replace(/[^0-9]/g, '') })}
              />
            </div>

            <div className="filter-row">
              <label className="filter-label">File</label>
              <select
                className="filter-input"
                value={draftFilters.file}
                onChange={(e) => setDraftFilters({ ...draftFilters, file: e.target.value })}
              >
                <option value="">All files</option>
                {fileOptions.map(f => <option key={f} value={f}>{f}</option>)}
              </select>
            </div>

            <div className="filter-row">
              <label className="filter-label">Source System</label>
              <select
                className="filter-input"
                value={draftFilters.sourceSystem}
                onChange={(e) => setDraftFilters({ ...draftFilters, sourceSystem: e.target.value })}
              >
                <option value="">All source systems</option>
                {sourceSystemOptions.map(s => <option key={s} value={s}>{s}</option>)}
              </select>
            </div>

            <div className="filter-row">
              <label className="filter-label">Coverage Tier</label>
              <input
                className="filter-input"
                type="text"
                placeholder="Contains..."
                value={draftFilters.coverageTier}
                onChange={(e) => setDraftFilters({ ...draftFilters, coverageTier: e.target.value })}
              />
            </div>

            <div className="filter-row">
              <label className="filter-label">Termination Date</label>
              <input
                className="filter-input"
                type="date"
                value={draftFilters.terminationDate}
                onChange={(e) => setDraftFilters({ ...draftFilters, terminationDate: e.target.value })}
              />
              <span className="filter-hint">Only filters Terminated Members table.</span>
            </div>

            <div className="filter-row">
              <label className="filter-label">Effective Date</label>
              <input
                className="filter-input"
                type="date"
                value={draftFilters.effectiveDate}
                onChange={(e) => setDraftFilters({ ...draftFilters, effectiveDate: e.target.value })}
              />
              <span className="filter-hint">Only filters New Members table.</span>
            </div>
                  </div>
                )}

                <div className="master-form-footer">
                  {(activeFilterCount > 0 || masterSearch || masterSearchInput || draftFilters !== appliedFilters) && (
                    <button type="button" className="filter-reset-btn" onClick={clearAllFilters}>Clear all</button>
                  )}
                  <button type="submit" className="filter-apply-btn">Search</button>
                </div>
              </form>
            </div>

            <div className="master-dashboard">
              {masterSummaryLoading && <div className="loading-state">Loading master data...</div>}
              {masterSummaryError && <div className="error-state">Error: {masterSummaryError}</div>}
              {!masterSummaryLoading && !masterSummaryError && masterSummary && (
                <>
                  <div className="master-meta-row">
                    <span>Months processed: {masterSummary.monthsProcessed.join(' · ')}</span>
                  </div>

                  {/* ACTIVE MEMBERS */}
                  <div className="master-section">
                    <h2 className="master-section-heading">
                      Active Members
                      <span className="master-section-count">{masterIsFiltered ? `${masterPages.active ? masterPages.active.matched.toLocaleString() : '...'} of ` : ''}{masterSummary.activeCount.toLocaleString()} {masterSummary.activeCount === 1 ? 'member' : 'members'}</span>
                    </h2>
                    {masterSummary.latestMonthLabel && (
                      masterSummary.latestMonthMissingFiles.length > 0 ? (
                        <div className="file-timelines">
                          <div className="file-timelines-heading file-timelines-toggle" role="button" tabIndex={0}
                               aria-expanded={!!missingOpen.active}
                               onClick={() => setMissingOpen(prev => ({ ...prev, active: !prev.active }))}
                               onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); setMissingOpen(prev => ({ ...prev, active: !prev.active })); } }}>
                            <span>
                            Files missing in {masterSummary.latestMonthLabel} (active data falls back to their last available month):
                            </span>
                            <span className="file-timelines-chevron" aria-hidden="true"><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">{missingOpen.active ? <path d="M6 15l6-6 6 6" /> : <path d="M6 9l6 6 6-6" />}</svg></span>
                          </div>
                          {missingOpen.active && masterSummary.fileTimelines
                            .filter(t => masterSummary.latestMonthMissingFiles.includes(t.file))
                            .map(t => (
                              <div key={t.file} className="file-timeline-row">
                                <div className="file-timeline-header">
                                  <span className="file-timeline-name">{t.file}:</span>{' '}
                                  <span className="file-timeline-last-label">Last Updated Month:</span>{' '}
                                  <span className="file-timeline-last">{t.lastUpdatedMonth || 'Never uploaded'}</span>
                                </div>
                                <div className="file-timeline-history">
                                  {t.history.map((entry, i) => (
                                    <span key={i} className="file-timeline-entry">
                                      <span className="file-timeline-month">{entry.month}</span>{' '}
                                      {entry.present ? (
                                        <span className="file-timeline-check">✓</span>
                                      ) : (
                                        <span className="file-timeline-missing">(Missing)</span>
                                      )}
                                    </span>
                                  ))}
                                </div>
                              </div>
                            ))}
                        </div>
                      ) : (
                        <div className="master-missing-files master-missing-files-none">
                          All {masterSummary.fileTimelines.length} files present for {masterSummary.latestMonthLabel}.
                        </div>
                      )
                    )}
                    {masterPages.active && masterPages.active.matched === 0 ? (
                      <div className="empty-state">No active members match the filter.</div>
                    ) : (
                      <div className="sortable-outer">
                        {(activeSorting || masterTableLoading.active) && (
                          <div className="sort-spinner-overlay">
                            <div className="sort-spinner" />
                            <div className="sort-spinner-label">Sorting...</div>
                          </div>
                        )}
                        <div className="master-table-wrapper">
                          <table className="master-table">
                          <thead>
                            <tr>{activeColumns.map(([key, label]) => (
                              <th
                                key={String(key)}
                                className={`sortable-header ${key === 'memberName' || key === 'group' || key === 'planName' ? 'col-name-header' : ''}`}
                                onClick={() => toggleSort(String(key), activeSort, setActiveSort, setActiveSorting)}
                              >
                                {label}
                                <SortArrow column={String(key)} sortState={activeSort} />
                              </th>
                            ))}</tr>
                          </thead>
                          <tbody>
                            {(masterPages.active ? masterPages.active.rows : []).map((row, i) => (
                              <tr key={i}>{renderMasterTableCells(row, activeColumns)}</tr>
                            ))}
                          </tbody>
                        </table>
                        </div>
                        {renderMasterPager('active')}
                      </div>
                    )}
                  </div>

                  {/* TERMINATED MEMBERS */}
                  <div className="master-section">
                    <h2 className="master-section-heading">
                      Terminated Members
                      <span className="master-section-count">{masterIsFiltered ? `${masterPages.terminated ? masterPages.terminated.matched.toLocaleString() : '...'} of ` : ''}{masterSummary.terminatedCount.toLocaleString()} {masterSummary.terminatedCount === 1 ? 'member' : 'members'}</span>
                    </h2>
                    {masterSummary.latestMonthLabel && (
                      masterSummary.latestMonthMissingFiles.length > 0 ? (
                        <div className="file-timelines">
                          <div className="file-timelines-heading file-timelines-toggle" role="button" tabIndex={0}
                               aria-expanded={!!missingOpen.terminated}
                               onClick={() => setMissingOpen(prev => ({ ...prev, terminated: !prev.terminated }))}
                               onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); setMissingOpen(prev => ({ ...prev, terminated: !prev.terminated })); } }}>
                            <span>
                            Files missing in {masterSummary.latestMonthLabel}:
                            </span>
                            <span className="file-timelines-chevron" aria-hidden="true"><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">{missingOpen.terminated ? <path d="M6 15l6-6 6 6" /> : <path d="M6 9l6 6 6-6" />}</svg></span>
                          </div>
                          {missingOpen.terminated && masterSummary.fileTimelines
                            .filter(t => masterSummary.latestMonthMissingFiles.includes(t.file))
                            .map(t => (
                              <div key={t.file} className="file-timeline-row">
                                <div className="file-timeline-header">
                                  <span className="file-timeline-name">{t.file}:</span>{' '}
                                  <span className="file-timeline-last-label">Last Updated Month:</span>{' '}
                                  <span className="file-timeline-last">{t.lastUpdatedMonth || 'Never uploaded'}</span>
                                </div>
                                <div className="file-timeline-history">
                                  {t.history.map((entry, i) => (
                                    <span key={i} className="file-timeline-entry">
                                      <span className="file-timeline-month">{entry.month}</span>{' '}
                                      {entry.present ? (
                                        <span className="file-timeline-check">✓</span>
                                      ) : (
                                        <span className="file-timeline-missing">(Missing)</span>
                                      )}
                                    </span>
                                  ))}
                                </div>
                              </div>
                            ))}
                        </div>
                      ) : (
                        <div className="master-missing-files master-missing-files-none">
                          All {masterSummary.fileTimelines.length} files present for {masterSummary.latestMonthLabel}.
                        </div>
                      )
                    )}
                    {masterPages.terminated && masterPages.terminated.matched === 0 ? (
                      <div className="empty-state">No terminated members match the filter.</div>
                    ) : (
                      <div className="sortable-outer">
                        {(terminatedSorting || masterTableLoading.terminated) && (
                          <div className="sort-spinner-overlay">
                            <div className="sort-spinner" />
                            <div className="sort-spinner-label">Sorting...</div>
                          </div>
                        )}
                        <div className="master-table-wrapper">
                          <table className="master-table">
                          <thead>
                            <tr>{terminatedColumns.map(([key, label]) => (
                              <th
                                key={String(key)}
                                className={`sortable-header ${key === 'memberName' || key === 'group' || key === 'planName' ? 'col-name-header' : ''}`}
                                onClick={() => toggleSort(String(key), terminatedSort, setTerminatedSort, setTerminatedSorting)}
                              >
                                {label}
                                <SortArrow column={String(key)} sortState={terminatedSort} />
                              </th>
                            ))}</tr>
                          </thead>
                          <tbody>
                            {(masterPages.terminated ? masterPages.terminated.rows : []).map((row, i) => (
                              <tr key={i}>{renderMasterTableCells(row, terminatedColumns)}</tr>
                            ))}
                          </tbody>
                        </table>
                        </div>
                        {renderMasterPager('terminated')}
                      </div>
                    )}
                  </div>

                  {/* NEW MEMBERS */}
                  <div className="master-section">
                    <h2 className="master-section-heading">
                      New Members
                      <span className="master-section-count">{masterIsFiltered ? `${masterPages.new ? masterPages.new.matched.toLocaleString() : '...'} of ` : ''}{masterSummary.newCount.toLocaleString()} {masterSummary.newCount === 1 ? 'member' : 'members'}</span>
                    </h2>
                    {masterSummary.latestMonthLabel && (
                      masterSummary.latestMonthMissingFiles.length > 0 ? (
                        <div className="file-timelines">
                          <div className="file-timelines-heading file-timelines-toggle" role="button" tabIndex={0}
                               aria-expanded={!!missingOpen.new}
                               onClick={() => setMissingOpen(prev => ({ ...prev, new: !prev.new }))}
                               onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); setMissingOpen(prev => ({ ...prev, new: !prev.new })); } }}>
                            <span>
                            Files missing in {masterSummary.latestMonthLabel}:
                            </span>
                            <span className="file-timelines-chevron" aria-hidden="true"><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">{missingOpen.new ? <path d="M6 15l6-6 6 6" /> : <path d="M6 9l6 6 6-6" />}</svg></span>
                          </div>
                          {missingOpen.new && masterSummary.fileTimelines
                            .filter(t => masterSummary.latestMonthMissingFiles.includes(t.file))
                            .map(t => (
                              <div key={t.file} className="file-timeline-row">
                                <div className="file-timeline-header">
                                  <span className="file-timeline-name">{t.file}:</span>{' '}
                                  <span className="file-timeline-last-label">Last Updated Month:</span>{' '}
                                  <span className="file-timeline-last">{t.lastUpdatedMonth || 'Never uploaded'}</span>
                                </div>
                                <div className="file-timeline-history">
                                  {t.history.map((entry, i) => (
                                    <span key={i} className="file-timeline-entry">
                                      <span className="file-timeline-month">{entry.month}</span>{' '}
                                      {entry.present ? (
                                        <span className="file-timeline-check">✓</span>
                                      ) : (
                                        <span className="file-timeline-missing">(Missing)</span>
                                      )}
                                    </span>
                                  ))}
                                </div>
                              </div>
                            ))}
                        </div>
                      ) : (
                        <div className="master-missing-files master-missing-files-none">
                          All {masterSummary.fileTimelines.length} files present for {masterSummary.latestMonthLabel}.
                        </div>
                      )
                    )}
                    {masterPages.new && masterPages.new.matched === 0 ? (
                      <div className="empty-state">No new members match the filter.</div>
                    ) : (
                      <div className="sortable-outer">
                        {(newSorting || masterTableLoading.new) && (
                          <div className="sort-spinner-overlay">
                            <div className="sort-spinner" />
                            <div className="sort-spinner-label">Sorting...</div>
                          </div>
                        )}
                        <div className="master-table-wrapper">
                          <table className="master-table">
                          <thead>
                            <tr>{newColumns.map(([key, label]) => (
                              <th
                                key={String(key)}
                                className={`sortable-header ${key === 'memberName' || key === 'group' || key === 'planName' ? 'col-name-header' : ''}`}
                                onClick={() => toggleSort(String(key), newSort, setNewSort, setNewSorting)}
                              >
                                {label}
                                <SortArrow column={String(key)} sortState={newSort} />
                              </th>
                            ))}</tr>
                          </thead>
                          <tbody>
                            {(masterPages.new ? masterPages.new.rows : []).map((row, i) => (
                              <tr key={i}>{renderMasterTableCells(row, newColumns)}</tr>
                            ))}
                          </tbody>
                        </table>
                        </div>
                        {renderMasterPager('new')}
                      </div>
                    )}
                  </div>
                </>
              )}
            </div>

                      </>
        )}

        {/* ==================== CONSULTANT REPORT TAB ==================== */}
        {(activeTab === 'consultant' || activeTab === 'consultant-directory') && (
          <div className="consultant-dashboard">
            {/* Header: title + month selector + actions */}
            <div className="consultant-header-row">
              <div className="consultant-title-block">
                <h2>{activeTab === 'consultant-directory' ? 'Consultant Directory' : 'Consultant Report'}</h2>
                <div className="consultant-subtitle">
                  {consultantSelectedMonth || 'Select or add a month to begin'}
                </div>
              </div>
              <div className="consultant-actions">
                {consultantMonthsList.length > 0 && (
                  <select
                    className="consultant-month-select"
                    value={consultantSelectedMonth}
                    onChange={(e) => setConsultantSelectedMonth(e.target.value)}
                    disabled={consultantMonthsLoading}
                  >
                    {/* If the current selection isn't in the list yet (fresh month), keep it visible */}
                    {consultantSelectedMonth && !consultantMonthsList.some(m => m.label === consultantSelectedMonth) && (
                      <option value={consultantSelectedMonth}>{consultantSelectedMonth} (new)</option>
                    )}
                    {consultantMonthsList.map(m => (
                      <option key={m.prefix} value={m.label}>{m.label}{m.complete ? '' : ' (incomplete)'}</option>
                    ))}
                  </select>
                )}
                <button
                  className="consultant-new-month-btn"
                  onClick={() => setShowNewMonthDialog(true)}
                  title="Add a new month to upload files for"
                >
                  Upload New Month
                </button>
                {consultantReportView?.report && (
                  <select
                    className="consultant-month-select"
                    value=""
                    disabled={consultantDownloading}
                    onChange={(e) => {
                      const v = e.target.value;
                      e.target.value = '';
                      if (!v) return;
                      if (v === '__ALL__') {
                        const r = consultantReportView.report!;
                        handleDownload(r.s3Key, r.filename);
                        if (consultantReportView.directory) {
                          // Small delay so both downloads fire cleanly in the same user gesture window
                          const d = consultantReportView.directory;
                          setTimeout(() => handleDownload(d.s3Key, d.filename), 300);
                        }
                      } else {
                        downloadConsultantSheet(v);
                      }
                    }}
                    title="Download the whole workbook, or one consultant's tab on its own"
                    style={{ minWidth: 210 }}
                  >
                    <option value="">
                      {consultantDownloading ? 'Preparing download...' : 'Download Excel'}
                    </option>
                    <option value="__ALL__">
                      GWU Consultant Report {consultantSelectedMonth}
                    </option>
                    {consultantTabNames.map(name => (
                      <option key={name} value={name}>
                        {name} Report {consultantSelectedMonth}
                      </option>
                    ))}
                  </select>
                )}
                {consultantReportView?.report && emailConsultantNames.length > 0
                  && (authUser?.isAdmin || authUser?.isPlatformAdmin) && (
                  <button
                    className="consultant-new-month-btn"
                    onClick={openEmailDialog}
                    title="Email each consultant their own report"
                  >
                    Email Consultants
                  </button>
                )}
              </div>
            </div>

            {consultantOpError && (
              <div className="consultant-error">
                {consultantOpError}
                <button className="consultant-error-dismiss" onClick={() => setConsultantOpError('')}>Dismiss</button>
              </div>
            )}

            {/* No month selected yet */}
            {!consultantSelectedMonth && !consultantMonthsLoading && (
              <div className="consultant-empty-state">
                <h3>No reports yet</h3>
                <p>Add a month, include its source files in the All Records tab, then generate the report.</p>
                <button className="consultant-primary-btn" onClick={() => setShowNewMonthDialog(true)}>+ Add Month</button>
              </div>
            )}

            {/* Included-files panel. There is no upload step and no file-count
                gate: whatever is included for this month in All Info is what the
                Lambda parses. Fewer or more than 10 files is allowed. */}
            {activeTab === 'consultant' && consultantSelectedMonth && (() => {
              const mfMonth = labelToManifestMonth(consultantSelectedMonth);
              const loadedManifest = !!mfMonth && manifestMonthsLoaded.has(mfMonth);
              const keys = mfMonth ? Array.from(includedByMonth[mfMonth] || []) : [];
              const nIncluded = keys.length;
              return (
                <div className="consultant-upload-panel">
                  <div className="consultant-upload-header">
                    <div className="consultant-upload-titlebar">
                      <h3>Included files for {consultantSelectedMonth}</h3>
                      <button
                        className="consultant-primary-btn"
                        onClick={handleConsultantGenerate}
                        disabled={consultantGenerating || nIncluded === 0}
                      >
                        {consultantGenerating ? 'Generating report...' : 'Generate Report'}
                      </button>
                    </div>
                    <div className="consultant-upload-progress">
                      {!loadedManifest ? (
                        'Loading inclusion manifest...'
                      ) : nIncluded === 0 ? (
                        <span style={{ color: 'var(--danger-text)' }}>
                          No files included for this month. Go to All Records, find {consultantSelectedMonth},
                          and click Include on the files this report should use.
                        </span>
                      ) : (
                        <>
                          {nIncluded} file{nIncluded !== 1 ? 's' : ''} included
                          {' · '}
                          <span style={{ color: 'rgba(var(--accent-rgb), 0.85)' }}>
                            inclusion is managed in the All Records tab
                          </span>
                        </>
                      )}
                    </div>
                    {consultantReportView?.report && (
                      <div className="consultant-overwrite-banner">
                        <span className="consultant-overwrite-icon">⚠</span>
                        <span>
                          {consultantSelectedMonth} already has a generated report.
                          Generating again overwrites it using the current included files.
                        </span>
                      </div>
                    )}
                  </div>

                  {nIncluded > 0 && (
                    <ul className="consultant-included-list">
                      {keys.sort().map((k) => (
                        <li key={k} className="consultant-included-item" title={k}>
                          <span className="consultant-included-name">{k.split('/').pop()}</span>
                          <span className="consultant-included-label">{classifyFile(k.split('/').pop() || '')}</span>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              );
            })()}

            {/* Loading spinner while report loads */}
            {consultantReportLoading && (
              <div className="loading-state">Loading report...</div>
            )}

            {/* Report viewer: Monthly page */}
            {activeTab === 'consultant' && consultantReportView?.report && (
              <div className="consultant-viewer-block">
                <div className="consultant-viewer-header">
                  <h3>Consultant Report</h3>
                  <div className="consultant-viewer-sub">
                    {consultantReportView.report.filename}
                    {consultantReportView.report.lastModified && (
                      <> · updated {new Date(consultantReportView.report.lastModified).toLocaleString()}</>
                    )}
                  </div>
                </div>
                {consultantReportView.report.sheets.length === 0 ? (
                  <div className="empty-state" style={{ padding: 24 }}>No sheets in the report file.</div>
                ) : (
                  <div className="bt-sheet-viewer">
                    <div className="bt-sheet-tabs">
                      {consultantReportView.report.sheets.map(s => (
                        <button
                          key={s.name}
                          className={`bt-sheet-tab ${consultantActiveReportSheet === s.name ? 'active' : ''}`}
                          onClick={() => setConsultantActiveReportSheet(s.name)}
                        >
                          {s.name}
                        </button>
                      ))}
                    </div>
                    {(() => {
                      const active = consultantReportView.report!.sheets.find(s => s.name === consultantActiveReportSheet)
                        || consultantReportView.report!.sheets[0];
                      if (!active) return null;
                      const cells = active.cells;
                      const columnWidths = active.columnWidths || [];
                      const maxCols = cells.reduce((m, r) => Math.max(m, r.length), 0);
                      return (
                        <div className="bt-sheet-scroll">
                          <table className="bt-sheet-table" style={{ tableLayout: 'fixed' }}>
                            <colgroup>
                              {Array.from({ length: maxCols }).map((_, i) => (
                                <col key={i} style={{ width: `${columnWidths[i] || 96}px` }} />
                              ))}
                            </colgroup>
                            <tbody>
                              {cells.map((row, ri) => (
                                <tr key={ri}>
                                  {row.map((cell, ci) => {
                                    if (cell.hidden) return null;
                                    const style: React.CSSProperties = {};
                                    if (cell.bg) style.backgroundColor = cell.bg;
                                    if (cell.fg) style.color = cell.fg;
                                    if (cell.b) style.fontWeight = 700;
                                    if (cell.i) style.fontStyle = 'italic';
                                    if (cell.a) style.textAlign = cell.a;
                                    if (cell.bl) style.borderLeft = cell.bl;
                                    if (cell.br) style.borderRight = cell.br;
                                    if (cell.bt) style.borderTop = cell.bt;
                                    if (cell.bb) style.borderBottom = cell.bb;
                                    return (
                                      <td
                                        key={ci}
                                        style={style}
                                        rowSpan={cell.rs}
                                        colSpan={cell.cs}
                                      >
                                        {cell.v}
                                      </td>
                                    );
                                  })}
                                </tr>
                              ))}
                            </tbody>
                          </table>
                        </div>
                      );
                    })()}
                  </div>
                )}
              </div>
            )}

            {/* Directory page: shown when this month has no directory yet */}
            {activeTab === 'consultant-directory' && consultantSelectedMonth && !consultantReportLoading && !consultantReportView?.directory && (
              <div className="empty-state">No consultant directory for {consultantSelectedMonth} yet. It is created when the Monthly report is generated.</div>
            )}

            {/* Directory viewer: Directory page */}
            {activeTab === 'consultant-directory' && consultantReportView?.directory && (
              <div className="consultant-viewer-block">
                <div className="consultant-viewer-header">
                  <h3>Consultant Directory</h3>
                  <div className="consultant-viewer-sub">
                    {consultantReportView.directory.filename}
                    {consultantReportView.directory.lastModified && (
                      <> · updated {new Date(consultantReportView.directory.lastModified).toLocaleString()}</>
                    )}
                  </div>
                </div>
                {consultantReportView.directory.sheets.length === 0 ? (
                  <div className="empty-state" style={{ padding: 24 }}>No sheets in the directory file.</div>
                ) : (
                  <div className="bt-sheet-viewer">
                    <div className="bt-sheet-tabs">
                      {consultantReportView.directory.sheets.map(s => (
                        <button
                          key={s.name}
                          className={`bt-sheet-tab ${consultantActiveDirectorySheet === s.name ? 'active' : ''}`}
                          onClick={() => setConsultantActiveDirectorySheet(s.name)}
                        >
                          {s.name}
                        </button>
                      ))}
                    </div>
                    {(() => {
                      const active = consultantReportView.directory!.sheets.find(s => s.name === consultantActiveDirectorySheet)
                        || consultantReportView.directory!.sheets[0];
                      if (!active) return null;
                      const cells = active.cells;
                      const columnWidths = active.columnWidths || [];
                      const maxCols = cells.reduce((m, r) => Math.max(m, r.length), 0);
                      return (
                        <div className="bt-sheet-scroll">
                          <table className="bt-sheet-table" style={{ tableLayout: 'fixed' }}>
                            <colgroup>
                              {Array.from({ length: maxCols }).map((_, i) => (
                                <col key={i} style={{ width: `${columnWidths[i] || 96}px` }} />
                              ))}
                            </colgroup>
                            <tbody>
                              {cells.map((row, ri) => (
                                <tr key={ri}>
                                  {row.map((cell, ci) => {
                                    if (cell.hidden) return null;
                                    const style: React.CSSProperties = {};
                                    if (cell.bg) style.backgroundColor = cell.bg;
                                    if (cell.fg) style.color = cell.fg;
                                    if (cell.b) style.fontWeight = 700;
                                    if (cell.i) style.fontStyle = 'italic';
                                    if (cell.a) style.textAlign = cell.a;
                                    if (cell.bl) style.borderLeft = cell.bl;
                                    if (cell.br) style.borderRight = cell.br;
                                    if (cell.bt) style.borderTop = cell.bt;
                                    if (cell.bb) style.borderBottom = cell.bb;
                                    return (
                                      <td key={ci} style={style} rowSpan={cell.rs} colSpan={cell.cs}>
                                        {cell.v}
                                      </td>
                                    );
                                  })}
                                </tr>
                              ))}
                            </tbody>
                          </table>
                        </div>
                      );
                    })()}
                  </div>
                )}
              </div>
            )}

            {/* New Month dialog */}


      {showNewMonthDialog && (
              <div className="consultant-modal-overlay" onClick={() => setShowNewMonthDialog(false)}>
                <div className="consultant-modal" onClick={(e) => e.stopPropagation()}>
                  <h3>Add a New Month</h3>
                  <p>Pick the month you're uploading source files for. Files will be stored at <code>consultant-inputs/YYYY-MM/</code>.</p>
                  <div className="consultant-modal-row">
                    <label>Month</label>
                    <select
                      value={newMonthDraft.monthIdx}
                      onChange={(e) => setNewMonthDraft(d => ({ ...d, monthIdx: parseInt(e.target.value, 10) }))}
                    >
                      {MONTH_NAMES_LONG.map((n, i) => (
                        <option key={i} value={i}>{n}</option>
                      ))}
                    </select>
                    <label>Year</label>
                    <input
                      type="number"
                      min={2020}
                      max={2099}
                      value={newMonthDraft.year}
                      onChange={(e) => setNewMonthDraft(d => ({ ...d, year: parseInt(e.target.value, 10) || d.year }))}
                    />
                  </div>
                  <div className="consultant-modal-actions">
                    <button className="consultant-secondary-btn" onClick={() => setShowNewMonthDialog(false)}>Cancel</button>
                    <button className="consultant-primary-btn" onClick={confirmNewMonth}>Add Month</button>
                  </div>
                </div>
              </div>
            )}

            {emailDlgOpen && (
              <div className="consultant-modal-overlay" onClick={() => { if (!emailBusy) setEmailDlgOpen(false); }}>
                <div className="consultant-modal email-modal" onClick={(e) => e.stopPropagation()}>
                  <h3>Email Consultants</h3>
                  <p>
                    Each ticked consultant gets one email with only their own report for <strong>{consultantSelectedMonth}</strong>{' '}attached
                    (the same file as in Download Excel). Each FNA team gets only its own tab. GWU is never emailed.
                    {emailInfo && <> Sent from <code>{emailInfo.from}</code>, with <code>{emailInfo.cc}</code> in CC.</>}
                  </p>

                  <div className="email-modal-testnote">
                    <strong>Test address: {emailInfo?.testTo || 'testdev@gigworkersuniverse.com'}</strong>
                    <span>&quot;Send test&quot; sends that consultant&apos;s email only to this address, with no CC. It never goes to the consultant.</span>
                  </div>

                  {emailInfoError && <div className="email-modal-error">{emailInfoError}</div>}
                  {!emailInfo && !emailInfoError && <div className="email-modal-note">Loading...</div>}

                  {emailInfo && (() => {
                    const placeholders = emailConsultantNames.filter(n => emailInfo.recipients[n]?.placeholder);
                    const allTicked = emailConsultantNames.every(n => emailSelected.has(n));
                    return (
                      <>
                        {placeholders.length > 0 && (
                          <div className="email-modal-warn">
                            {placeholders.length} consultant{placeholders.length !== 1 ? 's have' : ' has'} no email address yet,
                            so {placeholders.length !== 1 ? 'their emails go' : 'the email goes'} to the placeholder address instead.
                          </div>
                        )}
                        {emailInfo.logError && <div className="email-modal-warn">Send history could not be loaded: {emailInfo.logError}</div>}

                        <div className="email-modal-list">
                          <div className="email-modal-row email-modal-head">
                            <label className="email-modal-check">
                              <input
                                type="checkbox"
                                checked={allTicked}
                                disabled={emailBusy}
                                onChange={() => setEmailSelected(allTicked ? new Set() : new Set(emailConsultantNames))}
                              />
                            </label>
                            <span>Consultant</span>
                            <span>Email to</span>
                            <span>Status</span>
                            <span />
                          </div>
                          {emailConsultantNames.map(name => {
                            const r = emailInfo.recipients[name];
                            const last = lastEmailSent(name);
                            const st = emailRowStatus[name];
                            return (
                              <div key={name} className="email-modal-row">
                                <label className="email-modal-check">
                                  <input
                                    type="checkbox"
                                    checked={emailSelected.has(name)}
                                    disabled={emailBusy}
                                    onChange={() => setEmailSelected(prev => {
                                      const next = new Set(prev);
                                      if (next.has(name)) next.delete(name); else next.add(name);
                                      return next;
                                    })}
                                  />
                                </label>
                                <span className="email-modal-name">{name}</span>
                                <span className="email-modal-to">
                                  {r ? r.to.map(addr => <span key={addr} className="email-modal-addr">{addr}</span>) : '-'}
                                  {r?.placeholder && <span className="email-modal-badge">Placeholder</span>}
                                </span>
                                <span className={`email-modal-status ${st ? `is-${st.state}` : ''}`}>
                                  {st ? (st.state === 'sending' ? 'Sending...' : st.msg)
                                      : last ? `Emailed ${new Date(last.at).toLocaleDateString('en-US', { month: 'short', day: 'numeric' })} by ${last.by.split('@')[0]}`
                                      : 'Not emailed yet'}
                                </span>
                                <button
                                  className="email-modal-test"
                                  disabled={emailBusy}
                                  onClick={() => sendConsultantEmails([name], true)}
                                  title={`Sends ${name}'s email only to the test address ${emailInfo.testTo || 'testdev@gigworkersuniverse.com'} (no CC). It does not go to ${name}.`}
                                >
                                  Send test
                                </button>
                              </div>
                            );
                          })}
                        </div>

                        {emailConsultantNames.some(n => emailSelected.has(n) && lastEmailSent(n)) && (
                          <div className="email-modal-warn">
                            Some ticked consultants were already emailed for this month. Sending again gives them a second copy.
                          </div>
                        )}
                      </>
                    );
                  })()}

                  <div className="consultant-modal-actions">
                    <button className="consultant-secondary-btn" disabled={emailBusy} onClick={() => setEmailDlgOpen(false)}>Close</button>
                    <button
                      className="consultant-primary-btn"
                      disabled={emailBusy || !emailInfo || emailSelected.size === 0}
                      onClick={() => sendConsultantEmails(emailConsultantNames.filter(n => emailSelected.has(n)), false)}
                    >
                      {emailBusy ? 'Sending...' : `Send to ${emailSelected.size} consultant${emailSelected.size !== 1 ? 's' : ''}`}
                    </button>
                  </div>
                </div>
              </div>
            )}
          </div>
        )}

        {/* ==================== BILLING TAB ==================== */}
        {activeTab === 'welfare' && !welfareUnlocked && (
          <div className="tab-panel">
            <div className="welfare-locked">
              <div className="welfare-locked-icon">&#128274;</div>
              <h2>Welfare is locked</h2>
              <p>
                This view holds the wire payment figures for NY Practice. It is
                restricted to administrators, who can grant you access for
                between 1 and 7 days.
              </p>
              <p className="welfare-locked-sub">
                Ask an administrator to open a window for{' '}
                <strong>{authUser?.email}</strong>. Your access will end
                automatically when the window closes.
              </p>
              {welfareAccess?.expiresAt && welfareMsLeft <= 0 && (
                <p className="welfare-locked-sub">
                  Your previous access expired on{' '}
                  {new Date(welfareAccess.expiresAt).toLocaleString()}.
                </p>
              )}
            </div>
          </div>
        )}

        {activeTab === 'welfare' && welfareUnlocked && (
          <div className="tab-panel">
            <div className="consultant-header">
              <div>
                <h2 className="consultant-title">Wire Payments to NY Practice</h2>
                <div className="consultant-sub">{welfareMonth || 'Select a month'}{welfareData?.creditMonth ? ` · credits from ${welfareData.creditMonth}` : ''}</div>
              </div>
              <div className="consultant-header-actions">
                <select
                  className="consultant-month-select"
                  value={welfareMonth}
                  onChange={(e) => { setWelfareMonth(e.target.value); setWelfareData(null); }}
                >
                  {welfareMonthOptions.map(m => <option key={m} value={m}>{m}</option>)}
                </select>
                <button
                  className="consultant-primary-btn"
                  onClick={downloadWelfareExcel}
                  disabled={!welfareData || welfareLoading}
                >
                  Download Excel
                </button>
              </div>
            </div>

            {/* A granted user sees exactly how long they have left, both here
                and in the rail, so the window never closes as a surprise. */}
            {welfareAccess?.reason === 'granted' && (
              <div className={`welfare-grant-banner ${welfareMsLeft < 3600_000 ? 'ending' : ''}`}>
                <span>&#128274;</span>
                <span>
                  Temporary access granted by <strong>{welfareAccess.grantedBy}</strong>.
                  Expires in <strong>{formatRemaining(welfareMsLeft)}</strong>
                  {' '}({new Date(welfareAccess.expiresAt!).toLocaleString()}).
                </span>
              </div>
            )}

            {/* Admin-only: who can see this tab, and for how long. */}
            {authUser?.isAdmin && (
              <div className="grant-panel">
                <div className="grant-panel-title">Who can access Welfare</div>
                <div className="grant-form">
                  <select
                    className="consultant-month-select grant-select"
                    value={grantEmail}
                    onChange={(e) => setGrantEmail(e.target.value)}
                    disabled={grantBusy || !dirUsers}
                  >
                    <option value="">
                      {dirUsers ? 'Select a user...' : 'Loading users...'}
                    </option>
                    {(dirUsers || [])
                      .filter(u => u.email !== authUser?.email)
                      .map(u => (
                        <option key={u.email} value={u.email}>
                          {u.name} ({u.email}) — {u.role}
                        </option>
                      ))}
                  </select>
                  <select
                    className="consultant-month-select"
                    value={grantDays}
                    onChange={(e) => setGrantDays(Number(e.target.value))}
                    disabled={grantBusy}
                  >
                    {[1, 2, 3, 4, 5, 6, 7].map(d => (
                      <option key={d} value={d}>{d} day{d > 1 ? 's' : ''}</option>
                    ))}
                  </select>
                  <button
                    className="consultant-primary-btn"
                    onClick={submitGrant}
                    disabled={grantBusy || !grantEmail.trim()}
                  >
                    {grantBusy ? 'Saving...' : 'Grant access'}
                  </button>
                </div>
                {dirError && <div className="consultant-error">{dirError}</div>}
                {grantError && <div className="consultant-error">{grantError}</div>}

                {grants && grants.length > 0 ? (
                  <table className="master-table grant-table">
                    <thead>
                      <tr>
                        <th>User</th><th>Granted by</th><th>Days</th>
                        <th>Expires</th><th>Status</th><th></th>
                      </tr>
                    </thead>
                    <tbody>
                      {grants.map((g, i) => (
                        <tr key={`${g.email}-${g.grantedAt}-${i}`}
                            className={g.active ? '' : 'grant-row-dim'}>
                          <td>{g.email}</td>
                          <td>{g.grantedBy}</td>
                          <td>{g.days}</td>
                          <td>{new Date(g.expiresAt).toLocaleString()}</td>
                          <td>
                            {g.revokedAt
                              ? <span className="grant-revoked">Revoked</span>
                              : g.active
                                ? <span className="grant-active">
                                    {formatRemaining(Date.parse(g.expiresAt) - nowTick)} left
                                  </span>
                                : <span className="grant-expired">Expired</span>}
                          </td>
                          <td>
                            {g.active && (
                              <button className="move-file-btn"
                                      onClick={() => revokeGrant(g.email)}
                                      disabled={grantBusy}>
                                Revoke
                              </button>
                            )}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                ) : (
                  <div className="grant-empty">
                    Nobody has been granted access. Only administrators can see this tab.
                  </div>
                )}
              </div>
            )}

            {/* Calculation notes. Kept above the table so the figures are never
                read without the rules that produced them. */}
            <div className="welfare-notes">
              <div className="welfare-notes-title">How these figures are calculated</div>
              <ul>
                <li><strong>Which files are used.</strong> Remittances are taken only from files <strong>Included</strong> in the All Records tab for <strong>this</strong> month. Credits are taken from the <strong>previous</strong> month, from <strong>any</strong> file regardless of Include status, except auto-excluded types (.pdf and .zip).</li>
                <li><strong>Why credits are a month behind.</strong> Remittances cover the current coverage month; credits cover the prior work period. So an August wire pairs August remittances with July credits.</li>
                <li><strong>Why the two rules differ.</strong> Some carriers ship several remittance files for one month; Cassena has Invoice, Vision and the main remittance. Inclusion is what identifies the correct one. Credits are often left un-included so they do not disturb the Consultant Report, so requiring inclusion would zero them out.</li>
                <li><strong>Month matching</strong> reads the month and year from the filename, the same way the All Records tab groups files.</li>
                <li><strong>Remittance Amount</strong> sums the amount column across <strong>every row</strong> of the remittance file. A member on two plans pays two premiums, so this is deliberately not de-duplicated.</li>
                <li><strong>Enrolled</strong> counts <strong>every member row</strong> of the remittance file, with no de-duplication: someone listed twice counts twice. Rows without a member name (totals and adjustment lines) are not counted.</li>
                <li><strong>GIG Cap Fee</strong> = Enrolled &times; fee rate.</li>
                <li><strong>Credit Amount</strong> sums the amount column of the matching credits file, taken as a <strong>positive magnitude</strong>. Credits files store their values as negatives, and the formula already subtracts them, so a negative here would add to the wire instead of reducing it. <strong>Credit Count</strong> is a <strong>raw row count</strong> with no de-duplication. Rows with no credits file show zero.</li>
                <li><strong>Credit Fees</strong> = Credit Count &times; fee rate.</li>
                <li><strong>NYP Wire</strong> = Remittance Amount &minus; GIG Cap Fee &minus; Credit Amount + Credit Fees.</li>
                <li><strong>Fee rates.</strong> These changed with the October 2026 template. The set in force for the selected month is marked <em>(applied)</em>.
                  <br /><strong>From October 2026{welfareData?.rateSet === 'current' ? ' (applied)' : ''}:</strong> Cassena 83, Tpa.com 131, GIG Credit Cards 120, Hartford 54, GWU3 131, BDSB 131, Northstead 142, Refresh 142, EP6 142 / 122, PIOPAC 127 / 112, Decisely GIG 1 52, Decisely GIG 2 118.
                  <br /><strong>Before October 2026{welfareData?.rateSet === 'legacy' ? ' (applied)' : ''}:</strong> Cassena 94, EP6 142, PIOPAC 142, and no Decisely rows. All other rates were the same.
                  <br /><span style={{ color: 'rgba(var(--ink), 0.5)' }}>Where two numbers are shown they are cap fee / credit fee: those rows use a different rate for each column. A single number is used for both.</span></li>
                <li><strong>Hartford</strong> is not a separate file. It is the subset of rows in the Corechoice T3 remittance whose Group is HARTFORD FUNDING, LTD.</li>
                <li><strong>Decisely GIG 1</strong> is the rest of the Corechoice T3 file, with the Hartford rows left out so those members are not billed twice. <strong>Decisely GIG 2</strong> is the Corechoice T1 file. Both appear from October 2026 onward.</li>
                <li><strong>GIG Credit Cards</strong> has no associated file, so its figures are left blank rather than shown as zero.</li>
                <li><strong>Unused files.</strong> Any eligible file for this month that maps to no row is listed in a warning above the table, so nothing is dropped silently.</li>
                <li>Figures start from <strong>June 2026</strong>; earlier months have no file set.</li>
              </ul>
            </div>

            {welfareError && <div className="consultant-error">{welfareError}</div>}
            {welfareLoading && <div className="loading-state">Calculating...</div>}

            {welfareData && !welfareLoading && (
              <>
                {welfareData.unmapped.length > 0 && (
                  <div className="consultant-overwrite-banner" style={{ marginBottom: 16 }}>
                    <span className="consultant-overwrite-icon">&#9888;</span>
                    <span>
                      Included but not used in this table: {welfareData.unmapped.join(', ')}
                    </span>
                  </div>
                )}
                <div className="table-wrap">
                  <table className="master-table welfare-table">
                    <thead>
                      <tr>
                        <th>Remittance</th>
                        <th>Remittance Amount</th>
                        <th>Enrolled</th>
                        <th>GIG Cap Fee</th>
                        <th>Credit Amount</th>
                        <th>Credit Count</th>
                        <th>Credit Fees</th>
                        <th>NYP Wire</th>
                      </tr>
                    </thead>
                    <tbody>
                      {welfareData.rows.map(r => (
                        <tr key={r.label} className={r.mapped ? '' : 'welfare-row-blank'}>
                          <td title={r.remittanceFile || 'No associated file'}>
                            {r.label}
                            {r.mapped && !r.remittanceFile && (
                              <span className="welfare-missing"> file not included</span>
                            )}
                          </td>
                          <td className="num">{r.mapped ? fmtUSD(r.amount) : ''}</td>
                          <td className="num">{r.mapped ? r.enrolled : ''}</td>
                          <td className="num">{r.mapped ? fmtUSD(r.capFee) : ''}</td>
                          <td className="num">{r.mapped ? fmtUSD(r.creditAmount) : ''}</td>
                          <td className="num">{r.mapped ? r.creditCount : ''}</td>
                          <td className="num">{r.mapped ? fmtUSD(r.creditFees) : ''}</td>
                          <td className="num welfare-wire">{r.mapped ? fmtUSD(r.nypWire) : ''}</td>
                        </tr>
                      ))}
                      <tr className="welfare-total-row">
                        <td>TOTAL</td>
                        <td className="num">{fmtUSD(welfareData.totals.amount)}</td>
                        <td className="num">{welfareData.totals.enrolled}</td>
                        <td className="num">{fmtUSD(welfareData.totals.capFee)}</td>
                        <td className="num">{fmtUSD(welfareData.totals.creditAmount)}</td>
                        <td className="num">{welfareData.totals.creditCount}</td>
                        <td className="num">{fmtUSD(welfareData.totals.creditFees)}</td>
                        <td className="num welfare-wire">{fmtUSD(welfareData.totals.nypWire)}</td>
                      </tr>
                    </tbody>
                  </table>
                </div>
              </>
            )}
          </div>
        )}

        {/* ==================== USERS TAB ==================== */}
        {activeTab === 'users' && canManage && (
          <div className="tab-panel">
            <p className="roles-intro">
              Everyone who has signed in to the dashboard, grouped by role, with permissions, account status, recent activity and Welfare access.
            </p>

            {dirError && <div className="consultant-error">{dirError}</div>}
            {!dirUsers && !dirError && <div className="loading-state">Loading users...</div>}

            {dirUsers && (
              <div className="master-table-wrapper">
                <table className="master-table roles-table">
                  <thead>
                    <tr>
                      <th>Role</th><th>Permissions</th><th>Name</th>
                      <th>Email</th><th>Account</th><th>Last active</th>
                      <th>First sign-in</th><th>Welfare access</th>
                    </tr>
                  </thead>
                  <tbody>
                    {ROLE_ORDER.flatMap(role => {
                      const group = dirUsers.filter(u => u.role === role);
                      const span = Math.max(group.length, 1);
                      const roleCells = (
                        <>
                          <td className="roles-role" rowSpan={span}>{role}</td>
                          <td className="roles-cando" rowSpan={span}>
                            <ul className="roles-points">
                              {ROLE_CAN_DO[role].map(p => <li key={p}>{p}</li>)}
                            </ul>
                          </td>
                        </>
                      );
                      // Keep the role visible even with nobody in it, so the
                      // table always explains all three roles.
                      if (group.length === 0) {
                        return [(
                          <tr key={`${role}-empty`} className="roles-group-start">
                            {roleCells}
                            <td colSpan={6} className="grant-empty roles-left">No accounts with this role</td>
                          </tr>
                        )];
                      }
                      return group.map((u, i) => {
                        const w = u.welfare;
                        const left = w?.status === 'active' && w.at ? Date.parse(w.at) - nowTick : 0;
                        let welfareCell = <span className="grant-expired">None</span>;
                        if (w?.status === 'always') {
                          welfareCell = <span className="grant-active">Always</span>;
                        } else if (w?.status === 'active' && left > 0) {
                          welfareCell = <span className="grant-active">Granted, {formatRemaining(left)} left</span>;
                        } else if (w?.status === 'active' || w?.status === 'expired') {
                          welfareCell = (
                            <span className="grant-expired">
                              Expired {w.at ? new Date(w.at).toLocaleDateString(undefined, { month: 'short', day: 'numeric' }) : ''}
                            </span>
                          );
                        } else if (w?.status === 'revoked') {
                          welfareCell = (
                            <span className="grant-revoked">
                              Revoked {w.at ? new Date(w.at).toLocaleDateString(undefined, { month: 'short', day: 'numeric' }) : ''}
                            </span>
                          );
                        }
                        return (
                          <tr key={u.email} className={i === 0 ? 'roles-group-start' : ''}>
                            {i === 0 && roleCells}
                            <td className="roles-left">{u.name}</td>
                            <td className="roles-left">{u.email}</td>
                            <td>
                              {u.enabled
                                ? <span className="grant-active">Active</span>
                                : <span className="grant-revoked">Disabled</span>}
                            </td>
                            <td>
                              {u.lastActive
                                ? new Date(u.lastActive).toLocaleString(undefined, { month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit' })
                                : <span className="grant-expired">Not recorded yet</span>}
                            </td>
                            <td>
                              {u.createdAt
                                ? new Date(u.createdAt).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' })
                                : ''}
                            </td>
                            <td>{welfareCell}</td>
                          </tr>
                        );
                      });
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        )}

        {activeTab === 'billing' && (
          <div className="billing-dashboard">
            {billingLoading && <div className="loading-state">Loading file...</div>}
            {billingError && <div className="error-state">Error: {billingError}</div>}
            {!billingLoading && !billingError && billingReport && (
              <>
                <div className="billing-header-row">
                  <div className="billing-title-block">
                    <h2>Billing</h2>
                    <div className="billing-subtitle">
                      {billingSelectedMonth} · Displaying: {billingReport.filename || (billingReport.sourceFile ? billingReport.sourceFile.split('/').pop() : 'no file loaded')}
                      {billingReport.approvedKey && (
                        <> · <span style={{ color: 'var(--success-text)', fontWeight: 600 }}>APPROVED FILE</span></>
                      )}
                    </div>
                  </div>
                  <div className="billing-actions">
                    <select
                      className="consultant-month-select"
                      value={billingSelectedMonthIdx}
                      onChange={(e) => setBillingSelectedMonthIdx(parseInt(e.target.value, 10))}
                      title="Month"
                    >
                      {MONTH_NAMES_LONG.map((n, i) => (
                        <option key={i} value={i}>{n}</option>
                      ))}
                    </select>
                    <select
                      className="consultant-month-select"
                      value={billingSelectedYear}
                      onChange={(e) => setBillingSelectedYear(parseInt(e.target.value, 10))}
                      title="Year"
                      style={{ minWidth: 110 }}
                    >
                      {/* Years: 3 back, current, 2 ahead. Adjust freely if needed. */}
                      {(() => {
                        const now = new Date().getFullYear();
                        const opts: number[] = [];
                        for (let y = now - 3; y <= now + 2; y++) opts.push(y);
                        return opts.map(y => <option key={y} value={y}>{y}</option>);
                      })()}
                    </select>
                    {/* Every role can upload the sources and generate. */}
                    <button
                      className="consultant-new-month-btn"
                      onClick={() => {
                        setBillingCardConnectFile(null);
                        setBillingRefreshFile(null);
                        setBillingSourcesError(null);
                        setShowBillingUploadModal(true);
                      }}
                      title="Upload CardConnect + Refresh source files for this month"
                    >
                      Upload Files
                    </button>
                    <button
                      className="consultant-primary-btn"
                      onClick={generateBillingReport}
                      disabled={billingGenerating}
                      title={`Re-run reconciliation for ${billingSelectedMonth} using the source files already in S3`}
                    >
                      {billingGenerating ? 'Generating...' : 'Generate Report'}
                    </button>
                    {/* Only meaningful when an uploaded file is overriding the
                        generated report, and only actionable by an admin. */}
                    {canManage && billingReport?.approvedKey && (
                      <button
                        className="consultant-new-month-btn"
                        onClick={resetBillingToDefault}
                        disabled={approvalSubmitting}
                        title="Discard the approved file and show the report generated by the reconciliation algorithm"
                      >
                        {approvalPending === '__reset__' ? 'Resetting...' : 'Reset to Default'}
                      </button>
                    )}
                    {billingReport.sourceFile && (
                      <button
                        className="billing-download-btn"
                        onClick={() => handleDownload(
                          billingReport.sourceFile!,
                          billingReport.filename || billingReport.sourceFile!.split('/').pop() || 'billing.xlsx'
                        )}
                        title="Download the currently displayed Excel file"
                      >
                        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" style={{ marginRight: 8, verticalAlign: '-2px' }}>
                          <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
                          <polyline points="7 10 12 15 17 10" />
                          <line x1="12" y1="15" x2="12" y2="3" />
                        </svg>
                        Download Excel
                      </button>
                    )}
                  </div>
                </div>

                {billingGenerateError && (
                  <div className="consultant-error">
                    {billingGenerateError}
                    <button className="consultant-error-dismiss" onClick={() => setBillingGenerateError(null)}>Dismiss</button>
                  </div>
                )}
                {billingGenerateResult && (
                  <div className="billing-generate-ok">
                    {billingGenerateResult}
                    <button className="consultant-error-dismiss" onClick={() => setBillingGenerateResult(null)}>Dismiss</button>
                  </div>
                )}

                {billingReport.sheets.length === 0 ? (
                  <div className="empty-state" style={{ padding: 32 }}>{billingReport.message || 'No sheets in this file.'}</div>
                ) : (
                  <div className="bt-sheet-viewer">
                    <div className="bt-sheet-tabs">
                      {billingReport.sheets.map(s => (
                        <button
                          key={s.name}
                          className={`bt-sheet-tab ${billingActiveSheet === s.name ? 'active' : ''}`}
                          onClick={() => setBillingActiveSheet(s.name)}
                        >
                          {s.name}
                        </button>
                      ))}
                    </div>
                    {(() => {
                      const active = billingReport.sheets.find(s => s.name === billingActiveSheet)
                        || billingReport.sheets[0];
                      if (!active) return null;
                      const cells = active.cells;
                      const columnWidths = active.columnWidths || [];
                      const maxCols = cells.reduce((m, r) => Math.max(m, r.length), 0);
                      return (
                        <div className="bt-sheet-scroll">
                          <table className="bt-sheet-table" style={{ tableLayout: 'fixed' }}>
                            <colgroup>
                              {Array.from({ length: maxCols }).map((_, i) => (
                                <col key={i} style={{ width: `${columnWidths[i] || 96}px` }} />
                              ))}
                            </colgroup>
                            <tbody>
                              {cells.map((row, ri) => (
                                <tr key={ri}>
                                  {row.map((cell, ci) => {
                                    if (cell.hidden) return null; // slave cell in a merge - master handles spans
                                    const style: React.CSSProperties = {};
                                    if (cell.bg) style.backgroundColor = cell.bg;
                                    if (cell.fg) style.color = cell.fg;
                                    if (cell.b) style.fontWeight = 700;
                                    if (cell.i) style.fontStyle = 'italic';
                                    if (cell.a) style.textAlign = cell.a;
                                    if (cell.bl) style.borderLeft = cell.bl;
                                    if (cell.br) style.borderRight = cell.br;
                                    if (cell.bt) style.borderTop = cell.bt;
                                    if (cell.bb) style.borderBottom = cell.bb;
                                    return (
                                      <td
                                        key={ci}
                                        style={style}
                                        rowSpan={cell.rs}
                                        colSpan={cell.cs}
                                      >
                                        {cell.v}
                                      </td>
                                    );
                                  })}
                                </tr>
                              ))}
                            </tbody>
                          </table>
                        </div>
                      );
                    })()}
                  </div>
                )}

                {/* Report Updates section - SAME chat data as Billing tab, with Approve button */}
                <div className="report-updates-section">
                  <h3 className="report-updates-heading">Report Updates</h3>
                  <div className="report-updates-subheading">
                    Post follow-ups, corrections, or attachments about this report. Attached files can be approved to replace the display above.
                    {updates.length > 0 && ` · ${updates.length} update${updates.length === 1 ? '' : 's'}`}
                  </div>

                  {updatesLoading && <div className="loading-state">Loading updates...</div>}
                  {updatesError && <div className="error-state">Error: {updatesError}</div>}

                  {!updatesLoading && !updatesError && (
                    <>
                      <div className="updates-list">
                        {updates.length === 0 ? (
                          <div className="empty-state" style={{ padding: 32 }}>No updates yet. Be the first to post.</div>
                        ) : (
                          updates.map((u) => (
                            <div key={u.id} className="update-card">
                              <div className="update-card-head">
                                <span className="update-name">{u.name}</span>
                                <span className="update-date">{formatUpdateDate(u.date)}</span>
                              </div>
                              <div className="update-comments">{u.comments}</div>
                              {u.filename && u.s3Key && (
                                <div className="update-file-row">
                                  <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" style={{ color: 'rgba(var(--accent-rgb), 0.7)' }}>
                                    <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
                                    <polyline points="14 2 14 8 20 8" />
                                  </svg>
                                  <span className="update-filename">{u.filename}</span>
                                  {u.size !== null && <span className="update-filesize">{formatFileSize(u.size)}</span>}
                                  <button className="update-download-btn" onClick={() => downloadUpdateFile(u)}>
                                    <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                                      <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
                                      <polyline points="7 10 12 15 17 10" />
                                      <line x1="12" y1="15" x2="12" y2="3" />
                                    </svg>
                                    Download
                                  </button>
                                  {billingReport?.approvedKey === u.s3Key ? (
                                    <span
                                      className="update-approved-tag"
                                      title="This file is the currently approved display"
                                    >
                                      ✓ Approved
                                    </span>
                                  ) : canManage ? (
                                    /* Admins only. The server enforces this too
                                       (requireAdmin on /api/billing/approve);
                                       hiding the button is just so members are
                                       not shown a control they cannot use. */
                                    <button
                                      className="update-approve-btn"
                                      onClick={() => u.s3Key && approveFile(u.s3Key)}
                                      disabled={approvalSubmitting}
                                      title="Approve this file to replace the display above"
                                    >
                                      {approvalPending === u.s3Key ? 'Approving...' : 'Approve'}
                                    </button>
                                  ) : null}
                                </div>
                              )}
                            </div>
                          ))
                        )}
                      </div>

                      <form className="upload-form" onSubmit={submitUpdate}>
                        <div className="upload-form-title">Post a new update</div>
                        {uploadError && <div className="upload-error">{uploadError}</div>}

                        <div className="upload-form-row">
                          <label>Your name <span className="required">*</span></label>
                          <input
                            className="upload-input"
                            type="text"
                            value={uploadName}
                            onChange={(e) => setUploadName(e.target.value)}
                            placeholder="e.g. Kowshik B"
                            disabled={uploading}
                            maxLength={100}
                          />
                        </div>

                        <div className="upload-form-row">
                          <label>Comments <span className="required">*</span></label>
                          <textarea
                            className="upload-input"
                            value={uploadComments}
                            onChange={(e) => setUploadComments(e.target.value)}
                            placeholder="What's this update about?"
                            disabled={uploading}
                            maxLength={2000}
                            rows={3}
                          />
                        </div>

                        <div className="upload-form-row">
                          <label>Attachment (optional)</label>
                          <input
                            id="billing-upload-file-test"
                            className="upload-file-input"
                            type="file"
                            onChange={(e) => setUploadFile(e.target.files?.[0] || null)}
                            disabled={uploading}
                          />
                        </div>

                        <div className="upload-form-actions">
                          <button className="upload-submit-btn" type="submit" disabled={uploading}>
                            {uploading ? 'Posting...' : 'Post update'}
                          </button>
                        </div>
                      </form>
                    </>
                  )}
                </div>
              </>
            )}
            {/* Upload Sources modal for Billing (CardConnect + Refresh) */}
            {showBillingUploadModal && (
              <div className="consultant-modal-overlay" onClick={() => setShowBillingUploadModal(false)}>
                <div className="consultant-modal" onClick={(e) => e.stopPropagation()} style={{ maxWidth: 560 }}>
                  <h3>Upload Source Files for {billingSelectedMonth}</h3>
                  <p>Both CardConnect and Refresh files are required. Existing files for this month will be overwritten.</p>

                  {billingSourcesError && (
                    <div className="consultant-error" style={{ marginBottom: 16 }}>
                      {billingSourcesError}
                    </div>
                  )}

                  <div className="billing-source-slot">
                    <div className="billing-source-label">CardConnect</div>
                    <div className="billing-source-picker">
                      <input
                        type="file"
                        accept=".xlsx,.xls,.csv"
                        id="billing-src-cc"
                        style={{ display: 'none' }}
                        onChange={(e) => setBillingCardConnectFile(e.target.files?.[0] || null)}
                      />
                      <button
                        className="consultant-secondary-btn"
                        onClick={() => document.getElementById('billing-src-cc')?.click()}
                        disabled={billingSourcesUploading}
                      >
                        {billingCardConnectFile ? 'Change File' : 'Choose File'}
                      </button>
                      <span className="billing-source-filename">
                        {billingCardConnectFile ? billingCardConnectFile.name : 'No file selected'}
                      </span>
                    </div>
                  </div>

                  <div className="billing-source-slot">
                    <div className="billing-source-label">Refresh</div>
                    <div className="billing-source-picker">
                      <input
                        type="file"
                        accept=".xlsx,.xls,.csv"
                        id="billing-src-rf"
                        style={{ display: 'none' }}
                        onChange={(e) => setBillingRefreshFile(e.target.files?.[0] || null)}
                      />
                      <button
                        className="consultant-secondary-btn"
                        onClick={() => document.getElementById('billing-src-rf')?.click()}
                        disabled={billingSourcesUploading}
                      >
                        {billingRefreshFile ? 'Change File' : 'Choose File'}
                      </button>
                      <span className="billing-source-filename">
                        {billingRefreshFile ? billingRefreshFile.name : 'No file selected'}
                      </span>
                    </div>
                  </div>

                  <div className="consultant-modal-actions" style={{ marginTop: 20 }}>
                    <button
                      className="consultant-secondary-btn"
                      onClick={() => setShowBillingUploadModal(false)}
                      disabled={billingSourcesUploading}
                    >
                      Cancel
                    </button>
                    <button
                      className="consultant-primary-btn"
                      onClick={submitBillingSourcesUpload}
                      disabled={billingSourcesUploading || !billingCardConnectFile || !billingRefreshFile}
                    >
                      {billingSourcesUploading ? 'Uploading...' : 'Upload'}
                    </button>
                  </div>
                </div>
              </div>
            )}
          </div>
        )}
      </section>

      <div className="wave-container">
        <div className="wave wave-1">
          <svg viewBox="0 0 2400 320" preserveAspectRatio="none" xmlns="http://www.w3.org/2000/svg" style={{ width: '100%', height: '100%' }}>
            <path d="M0,160 C200,100 400,220 600,160 C800,100 1000,220 1200,160 C1400,100 1600,220 1800,160 C2000,100 2200,220 2400,160 L2400,320 L0,320 Z" fill="rgba(30, 80, 200, 0.25)" />
          </svg>
        </div>
        <div className="wave wave-2">
          <svg viewBox="0 0 2400 320" preserveAspectRatio="none" xmlns="http://www.w3.org/2000/svg" style={{ width: '100%', height: '100%' }}>
            <path d="M0,200 C300,140 500,260 800,200 C1100,140 1300,260 1600,200 C1900,140 2100,260 2400,200 L2400,320 L0,320 Z" fill="rgba(50, 110, 230, 0.3)" />
          </svg>
        </div>
        <div className="wave wave-3">
          <svg viewBox="0 0 2400 320" preserveAspectRatio="none" xmlns="http://www.w3.org/2000/svg" style={{ width: '100%', height: '100%' }}>
            <path d="M0,240 C250,180 450,300 700,240 C950,180 1150,300 1400,240 C1650,180 1850,300 2100,240 C2200,220 2300,260 2400,240 L2400,320 L0,320 Z" fill="rgba(90, 150, 255, 0.4)" />
          </svg>
        </div>
      </div>

      {/* APPROVAL PASSCODE MODAL - Billing tab, rendered at root level */}

      {/* UPLOAD FILES MODAL - rendered at root level so it's available from any tab */}
      {uploadModalOpen && (
        <>
          <div className="upload-modal-overlay" onClick={closeUploadModal} />
          <div className="upload-modal">
            <div className="upload-modal-header">
              <h3>Upload Files to S3</h3>
              <button className="close-btn" onClick={closeUploadModal}>Close</button>
            </div>

            <div className="upload-modal-controls">
              <label className="upload-month-label">Month &amp; Year:</label>
              <select
                className="upload-select"
                value={uploadMonth}
                onChange={e => setUploadMonth(parseInt(e.target.value, 10))}
              >
                {MONTH_NAMES.map((n, i) => (
                  <option key={i} value={i}>{n}</option>
                ))}
              </select>
              <select
                className="upload-select"
                value={uploadYear}
                onChange={e => setUploadYear(parseInt(e.target.value, 10))}
              >
                {[2024, 2025, 2026, 2027, 2028].map(y => (
                  <option key={y} value={y}>{y}</option>
                ))}
              </select>
              <span className="upload-hint">Applies to all files below</span>
            </div>

            <div className="upload-modal-body">
              {Object.values(uploadRowStatus).some(s => s && s.kind === 'success') && (
                <div className="upload-notice">
                  Upload complete. Please switch to the <strong>All Records</strong> tab and verify the uploaded file(s) appear in the correct month. If any file is missing, refresh the page.
                </div>
              )}
              <table className="upload-table">
                <thead>
                  <tr>
                    <th className="upload-col-name">File</th>
                    <th className="upload-col-file">Choose file</th>
                    <th className="upload-col-action">Action</th>
                  </tr>
                </thead>
                <tbody>
                  {CANONICAL_FILES.map(label => {
                    const file = uploadRowFiles[label] || null;
                    const status: UploadRowStatus = uploadRowStatus[label] || { kind: 'idle' };
                    const existingFiles = existingFilesForRow(label);
                    const isBusy = status.kind === 'uploading';
                    return (
                      <tr key={label}>
                        <td className="upload-col-name">{label}</td>
                        <td className="upload-col-file">
                          <label className="file-picker-btn">
                            Choose file
                            <input
                              type="file"
                              accept=".xlsx,.xls,.csv"
                              onChange={e => handleRowFileChange(label, e.target.files?.[0] || null)}
                              disabled={isBusy}
                              style={{ display: 'none' }}
                            />
                          </label>
                          {file && (
                            <>
                              <span className="file-picker-name" title={file.name}>{file.name}</span>
                              <button
                                className="file-picker-cancel"
                                onClick={() => handleRowFileChange(label, null)}
                                disabled={isBusy}
                                title="Clear the selected file"
                              >
                                Cancel
                              </button>
                            </>
                          )}
                        </td>
                        <td className="upload-col-action">
                          {/* Existing matches shown inline, always visible when present */}
                          {existingFiles.length > 0 && status.kind !== 'success' && (
                            <div className="upload-exists-prompt">
                              <div className="upload-exists-msg">
                                {existingFiles.length} existing file{existingFiles.length === 1 ? '' : 's'} for {MONTH_NAMES[uploadMonth]} {uploadYear}:
                              </div>
                              <ul className="upload-existing-list">
                                {existingFiles.map(f => (
                                  <li key={f.key} className="upload-existing-row">
                                    <a
                                      href={`/api/master/download-existing?key=${encodeURIComponent(f.key)}`}
                                      download
                                      className="upload-existing-link"
                                      title={f.key}
                                    >
                                      {f.filename}
                                    </a>
                                    <span className="upload-existing-size">({formatBytes(f.size)})</span>
                                    <button
                                      className="upload-row-btn upload-override-btn"
                                      onClick={() => handleRowOverrideOne(label, f.key)}
                                      disabled={!file || isBusy}
                                      title={!file ? 'Select a file first' : 'Replace this file with your new upload'}
                                    >
                                      Override this
                                    </button>
                                  </li>
                                ))}
                              </ul>
                            </div>
                          )}
                          {/* Add-new button - shows once a file has been picked, regardless of existing matches */}
                          {file && status.kind === 'idle' && (
                            <div className="upload-add-new-row">
                              <button className="upload-row-btn upload-addnew-btn" onClick={() => handleRowAddNew(label)}>
                                {existingFiles.length > 0 ? 'Add new (do not override)' : 'Upload'}
                              </button>
                            </div>
                          )}
                          {!file && existingFiles.length === 0 && status.kind === 'idle' && (
                            <span className="upload-status-muted">-</span>
                          )}
                          {status.kind === 'uploading' && (
                            <span className="upload-status-progress">Uploading...</span>
                          )}
                          {status.kind === 'success' && (
                            <span className="upload-status-success">
                              ✓ {status.overridden ? 'Replaced' : 'Uploaded'} as {status.renamedTo}
                            </span>
                          )}
                          {status.kind === 'error' && (
                            <span className="upload-status-error">
                              Error: {status.message}
                            </span>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>

            <div className="upload-modal-footer">
              <button className="close-btn" onClick={closeUploadModal}>Close</button>
            </div>
          </div>
        </>
      )}
      {moveFile && (
      <>
      <div className="upload-modal-overlay" onClick={() => !moveBusy && setMoveFile(null)} />
      <div className="upload-modal move-dialog">
      <div className="upload-modal-header">
        <h3>Move file</h3>
        <button className="close-btn" onClick={() => setMoveFile(null)} disabled={moveBusy}>Close</button>
      </div>

      <div className="move-current">
        <div className="move-label-sm">Current file</div>
        <code className="move-filename">{moveFile.filename}</code>
      </div>

      <div className="move-field">
        <label className="move-label-sm">Desired file type</label>
        <select className="consultant-month-select" value={moveLabel}
                onChange={(e) => setMoveLabel(e.target.value)} disabled={moveBusy}>
          <option value="">Select a type...</option>
          {MOVE_LABELS.map(l => <option key={l} value={l}>{l}</option>)}
        </select>
      </div>

      <div className="move-row">
        <div className="move-field" style={{ flex: 1 }}>
          <label className="move-label-sm">Desired month</label>
          <select className="consultant-month-select" value={moveMonth}
                  onChange={(e) => setMoveMonth(Number(e.target.value))} disabled={moveBusy}>
            {MONTH_NAMES.map((m, i) => <option key={m} value={i}>{m}</option>)}
          </select>
        </div>
        <div className="move-field" style={{ flex: 1 }}>
          <label className="move-label-sm">Desired year</label>
          <select className="consultant-month-select" value={moveYear}
                  onChange={(e) => setMoveYear(Number(e.target.value))} disabled={moveBusy}>
            {(() => {
              const now = new Date().getFullYear();
              const out = [];
              for (let y = now - 3; y <= now + 1; y++) out.push(y);
              return out.map(y => <option key={y} value={y}>{y}</option>);
            })()}
          </select>
        </div>
      </div>

      {/* Show the resulting name before committing: the filename is what
          drives every downstream calculation. */}
      {moveLabel && (
        <div className="move-preview">
          <div className="move-label-sm">Will be renamed to</div>
          <code className="move-filename move-filename-new">{movePreviewName()}</code>
        </div>
      )}

      <div className="consultant-overwrite-banner" style={{ marginTop: 14 }}>
        <span className="consultant-overwrite-icon">&#9888;</span>
        <span>
          The filename decides everything downstream: which month it appears
          under, and whether it counts toward Master, Consultant and Welfare
          figures. If this file is currently included, that carries over.
        </span>
      </div>

      {moveError && <div className="consultant-error" style={{ marginTop: 14 }}>{moveError}</div>}

      <div className="upload-modal-actions">
        <button className="close-btn" onClick={() => setMoveFile(null)} disabled={moveBusy}>Cancel</button>
        <button
          className="consultant-primary-btn"
          onClick={() => submitMove(moveError?.includes('already exists') === true)}
          disabled={moveBusy || !moveLabel || movePreviewName() === moveFile.filename}
        >
          {moveBusy ? 'Moving...'
            : moveError?.includes('already exists') ? 'Replace existing file'
            : 'Move file'}
        </button>
      </div>
      </div>
      </>
      )}

      </div>
    </main>
  );
}