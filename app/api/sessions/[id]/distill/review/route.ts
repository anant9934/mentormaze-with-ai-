import { NextRequest, NextResponse } from "next/server";
import { requireBookingAccess } from "@/lib/auth/booking-access";
import { SessionDistiller } from "@/lib/mentorship/session-distiller";
import { distillerErrorResponse } from "@/lib/mentorship/distiller-http";

export const dynamic = "force-dynamic";

/**
 * POST — 1-click mentor review of the latest distillation.
 * Body: { action: "approve" | "reject", edits?: Distillation }
 * Approve publishes into session_notes, which ASTRION reads on the student's next turn.
 */
export async function POST(req: NextRequest, { params }: { params: { id: string } }) {
  const access = await requireBookingAccess(req, params.id);
  if (access.errorResponse) return access.errorResponse;
  if (!access.access.isMentor && !access.access.isAdmin) {
    return NextResponse.json({ success: false, error: "Only the session's mentor can review this summary." }, { status: 403 });
  }

  const body = await req.json().catch(() => ({}));
  const action = body?.action;
  if (action !== "approve" && action !== "reject") {
    return NextResponse.json({ success: false, error: 'action must be "approve" or "reject".' }, { status: 400 });
  }

  try {
    const rec =
      action === "approve"
        ? await SessionDistiller.approve(params.id, access.access.user.id, body?.edits)
        : await SessionDistiller.reject(params.id, access.access.user.id);
    return NextResponse.json({ success: true, distillation: rec, canReview: true });
  } catch (err) {
    return distillerErrorResponse(err);
  }
}
