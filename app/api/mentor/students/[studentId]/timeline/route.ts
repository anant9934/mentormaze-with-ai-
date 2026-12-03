import { NextRequest, NextResponse } from "next/server";
import { requireAuth } from "@/lib/auth/server-auth";
import { sharedRateLimiter } from "@/lib/security/shared-rate-limiter";
import { ALL_SOURCES, TimelineAccessError, TimelineService, type TimelineSource } from "@/lib/mentorship/timeline-service";

export const dynamic = "force-dynamic";

/**
 * GET /api/mentor/students/:studentId/timeline?sources=HUMAN_SESSION,AI_SESSION&cursor=…&limit=20
 * Mentor (with a booking with this student) or admin only. See TimelineService for visibility rules.
 */
export async function GET(req: NextRequest, { params }: { params: { studentId: string } }) {
  const auth = await requireAuth(req);
  if (auth.errorResponse) return auth.errorResponse;

  const limit = await sharedRateLimiter.check(`timeline:${auth.user.id}`, 120, 60);
  if (!limit.success) {
    return NextResponse.json({ success: false, error: "Too many requests." }, { status: 429 });
  }

  const sp = req.nextUrl.searchParams;
  const sources = (sp.get("sources") || "")
    .split(",")
    .map((s) => s.trim().toUpperCase())
    .filter((s): s is TimelineSource => (ALL_SOURCES as string[]).includes(s));
  const pageSize = Number(sp.get("limit")) || 20;

  try {
    const page = await TimelineService.getTimeline({
      caller: { id: auth.user.id, role: auth.user.role },
      studentUserId: params.studentId,
      sources,
      cursor: sp.get("cursor"),
      limit: pageSize,
    });
    return NextResponse.json({ success: true, ...page }, { headers: { "Cache-Control": "private, no-store" } });
  } catch (err) {
    if (err instanceof TimelineAccessError) {
      return NextResponse.json({ success: false, error: err.message }, { status: err.status });
    }
    console.error("[API timeline] failed:", err);
    return NextResponse.json({ success: false, error: "Couldn't load the timeline." }, { status: 500 });
  }
}
