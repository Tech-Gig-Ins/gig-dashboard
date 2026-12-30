// app/api/consultant/download-sheet/route.ts
//
// GET ?month=August%202026&consultant=GWU
//
// Returns an .xlsx containing ONLY that consultant's tab, extracted from the
// month's GWU_Consultant_Report. Shared tabs (Summary, Unassigned, New/Dropped
// Companies, Notes, comparisons) are deliberately excluded - those belong to
// the full report only.
//
// The workbook is built in lib/consultantSheet.ts, which the consultant email
// route also uses, so the download and the emailed attachment are the same file.

import { NextRequest, NextResponse } from 'next/server';
import { requireAuth } from '@/lib/auth';
import { buildConsultantWorkbook, monthToPrefix, SheetNotFoundError } from '@/lib/consultantSheet';

export async function GET(req: NextRequest) {
  // Auth boundary. proxy.ts only does an optimistic cookie check;
  // this is what actually verifies the token and role.
  const gate = await requireAuth(req);
  if (gate instanceof NextResponse) return gate;

  const { searchParams } = new URL(req.url);
  const month = searchParams.get('month') || '';
  const consultant = searchParams.get('consultant') || '';

  if (!month || !consultant) {
    return NextResponse.json(
      { error: 'month and consultant are both required' }, { status: 400 }
    );
  }
  if (!monthToPrefix(month)) {
    return NextResponse.json({ error: `Could not parse month "${month}"` }, { status: 400 });
  }

  try {
    const { buffer, filename } = await buildConsultantWorkbook(month, consultant);
    return new NextResponse(buffer as any, {
      status: 200,
      headers: {
        'Content-Type':
          'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        'Content-Disposition': `attachment; filename="${filename}"`,
        'Content-Length': String(buffer.byteLength),
        'Cache-Control': 'no-store',
      },
    });
  } catch (err: any) {
    if (err instanceof SheetNotFoundError) {
      return NextResponse.json(
        { error: err.message, ...(err.available ? { available: err.available } : {}) },
        { status: 404 }
      );
    }
    console.error('consultant/download-sheet error:', err);
    return NextResponse.json(
      { error: err.message || 'Failed to build the consultant workbook' },
      { status: 500 }
    );
  }
}

export const runtime = 'nodejs';