import { NextRequest, NextResponse } from "next/server";
import { requireBookingAccess } from "@/lib/auth/booking-access";
import { SessionDistiller, MAX_TRANSCRIPT_CHARS } from "@/lib/mentorship/session-distiller";
import { distillerErrorResponse } from "@/lib/mentorship/distiller-http";
import { sharedRateLimiter } from "@/lib/security/shared-rate-limiter";

export const dynamic = "force-dynamic";

/**
 * GET  — latest distillation for the session.
 *        Mentor/admin: any status (for review). Student: only once published.
 */
export async function GET(req: NextRequest, { params }: { params: { id: string } }) {
  const access = await requireBookingAccess(req, params.id);
  if (access.errorResponse) return access.errorResponse;
  const { isMentor, isAdmin } = access.access;

  try {
    // Opportunistically publish anything past its 24h review window.
    await SessionDistiller.publishDue(5, access.access.booking.student_user_id).catch(() => 0);
    const canReview = isMentor || isAdmin;
    const rec = await SessionDistiller.getLatest(params.id);
    if (!rec) return NextResponse.json({ success: true, distillation: null, canReview });

    const published = rec.status === "approved" || rec.status === "auto_published";
    if (!canReview && !published) {
      return NextResponse.json({ success: true, distillation: null, canReview });
    }
    return NextResponse.json({ success: true, distillation: rec, canReview });
  } catch (err) {
    return distillerErrorResponse(err);
  }
}

/**
 * POST — generate a new distillation (mentor/admin only).
 * Body: { transcriptText?: string }  — omit to use the stored call transcript.
 */
export async function POST(req: NextRequest, { params }: { params: { id: string } }) {
  const access = await requireBookingAccess(req, params.id);
  if (access.errorResponse) return access.errorResponse;
  if (!access.access.isMentor && !access.access.isAdmin) {
    return NextResponse.json({ success: false, error: "Only the session's mentor can generate a summary." }, { status: 403 });
  }

  // Each run is an LLM call: cap per mentor to stop accidental or abusive loops.
  const limit = await sharedRateLimiter.check(`distill:${access.access.user.id}`, 10, 3600);
  if (!limit.success) {
    return NextResponse.json({ success: false, error: "Too many summaries generated. Try again later." }, { status: 429 });
  }

  const body = await req.json().catch(() => ({}));
  const transcriptText = typeof body?.transcriptText === "string" ? body.transcriptText : undefined;
  if (transcriptText && transcriptText.length > MAX_TRANSCRIPT_CHARS) {
    return NextResponse.json({ success: false, error: `Transcript is longer than ${MAX_TRANSCRIPT_CHARS} characters.` }, { status: 413 });
  }

  try {
    const rec = await SessionDistiller.distill({ bookingId: params.id, mentorText: transcriptText });
    return NextResponse.json({ success: true, distillation: rec, canReview: true });
  } catch (err) {
    return distillerErrorResponse(err);
  }
}
