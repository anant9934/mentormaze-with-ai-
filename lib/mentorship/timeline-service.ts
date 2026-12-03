/**
 * Mentor Timeline: one chronological view of a student across human sessions, ASTRION,
 * escalations and (when connected) the Tathastu ecosystem.
 *
 * Read-time aggregation, no timeline table: every source is queried in parallel with
 * Promise.allSettled, so one failing source degrades to a status flag instead of a 500.
 *
 * Visibility rules (enforced here, not in the UI):
 *  - The caller must be an admin or a mentor with at least one booking with the student.
 *  - The caller's own sessions are always visible. Other mentors' sessions, ASTRION activity,
 *    escalations and ecosystem events need the student's `mentor_sharing` consent;
 *    ecosystem events also need `external_data_integration`. Withheld sources are listed
 *    in `redactedSources` so the UI can say why rather than show an empty feed.
 *  - mentor_private_notes: returned only to the mentor who wrote them.
 *  - Unapproved (pending_review) distillations: only to the mentor who ran that session.
 *  - ASTRION chats: counts and topic only, never message content.
 */
import { sql } from "drizzle-orm";
import { getDb } from "@/lib/db";
import { StudentConsentService } from "@/lib/ai-mentor/student-consent-service";
import { SessionDistiller, ensureDistillationsTable, AUTO_PUBLISH_MIN_CONFIDENCE } from "@/lib/mentorship/session-distiller";
import { ensureEscalationsTable } from "@/lib/mentorship/escalation-log";

export type TimelineSource = "HUMAN_SESSION" | "AI_SESSION" | "TATHASTU_LEARN" | "COLLABORATE" | "ESCALATION";
export const ALL_SOURCES: TimelineSource[] = ["HUMAN_SESSION", "AI_SESSION", "TATHASTU_LEARN", "COLLABORATE", "ESCALATION"];

export interface TimelineEvent {
  id: string; // source-prefixed, unique across sources
  source: TimelineSource;
  occurredAt: string; // ISO-8601, millisecond precision
  title: string;
  summary: string;
  badges: string[];
  metadata: {
    sessionId?: string;
    mentorName?: string;
    isOwnSession?: boolean;
    openTasksCount?: number;
    hasPendingReview?: boolean;
    privateNote?: string; // only ever the caller's own
    deepLink?: string;
  };
}

export type SourceStatus = "ok" | "redacted" | "unavailable" | "not_connected";

export interface TimelinePage {
  student: { id: string; name: string };
  events: TimelineEvent[];
  nextCursor: string | null;
  sourceStatus: Record<TimelineSource, SourceStatus>;
  redactedSources: TimelineSource[];
  pinned: PinnedState | null; // first page only
}

export interface PinnedState {
  priorityOverrides: { directive: string; rationale: string; setBy: string; setAt: string; status: string; bookingId: string }[];
  actionItems: { text: string; bookingId: string; sessionAt: string }[];
  escalations: { reason: string; targetDomain: string | null; at: string }[];
}

/** Pluggable feed for external ecosystem sources. The default reports "not connected". */
export interface EcosystemFeed {
  fetch(source: "TATHASTU_LEARN" | "COLLABORATE", studentUserId: string, before: Cursor | null, limit: number): Promise<TimelineEvent[]>;
}

export class EcosystemNotConnected extends Error {}

const notConnectedFeed: EcosystemFeed = {
  async fetch() {
    // The current Tathastu connector only pushes outcomes; it has no activity feed to read.
    throw new EcosystemNotConnected("No Tathastu activity feed is configured.");
  },
};

export class TimelineAccessError extends Error {
  constructor(public status: 401 | 403 | 404, message: string) {
    super(message);
  }
}

export interface Cursor {
  at: string; // ISO ms
  id: string;
}

export function encodeCursor(c: Cursor): string {
  return Buffer.from(`${c.at}|${c.id}`, "utf8").toString("base64url");
}

export function decodeCursor(raw: string | null | undefined): Cursor | null {
  if (!raw) return null;
  try {
    const [at, ...rest] = Buffer.from(raw, "base64url").toString("utf8").split("|");
    const id = rest.join("|");
    if (!id || Number.isNaN(Date.parse(at))) return null;
    return { at: new Date(at).toISOString(), id };
  } catch {
    return null;
  }
}

/** Strict descending order on (occurredAt, id): stable across pages. */
function compareDesc(a: TimelineEvent, b: TimelineEvent): number {
  if (a.occurredAt !== b.occurredAt) return a.occurredAt < b.occurredAt ? 1 : -1;
  return a.id < b.id ? 1 : a.id > b.id ? -1 : 0;
}

function isBefore(e: TimelineEvent, c: Cursor | null): boolean {
  if (!c) return true;
  return e.occurredAt < c.at || (e.occurredAt === c.at && e.id < c.id);
}

const rowsOf = (r: any): any[] => r?.rows || r || [];
const iso = (v: any) => new Date(v).toISOString();
const json = (v: any) => (typeof v === "string" ? safeParse(v) : v);
function safeParse(s: string) {
  try {
    return JSON.parse(s);
  } catch {
    return null;
  }
}
function itemText(x: any): string {
  if (typeof x === "string") return x;
  if (x && typeof x === "object") return String(x.title ?? x.text ?? x.task ?? "");
  return "";
}
function clip(s: string, n: number) {
  const t = s.replace(/\s+/g, " ").trim();
  return t.length > n ? t.slice(0, n - 1) + "…" : t;
}

// SQL keyset predicate on a millisecond-truncated timestamp, so JS ISO cursors compare exactly.
function keyset(tsExpr: any, idExpr: any, c: Cursor | null) {
  if (!c) return sql`TRUE`;
  return sql`(${tsExpr} < ${c.at}::timestamptz OR (${tsExpr} = ${c.at}::timestamptz AND ${idExpr} < ${c.id}))`;
}

export class TimelineService {
  static ecosystemFeed: EcosystemFeed = notConnectedFeed;
  static ecosystemTimeoutMs = 2500;

  /** Throws TimelineAccessError unless the caller may see this student's timeline. */
  static async authorize(
    caller: { id: string; role: string },
    studentUserId: string
  ): Promise<{ mentorProfileId: string | null; isAdmin: boolean; studentName: string }> {
    const db = getDb();
    const isAdmin = caller.role === "admin" || caller.role === "super_admin";
    const student = rowsOf(
      await db.execute(sql`SELECT id, display_name FROM users WHERE id::text = ${studentUserId} LIMIT 1;`)
    )[0];
    if (!student) throw new TimelineAccessError(404, "Student not found.");

    const profile = rowsOf(
      await db.execute(sql`SELECT id FROM mentor_profiles WHERE user_id::text = ${caller.id} LIMIT 1;`)
    )[0];
    const mentorProfileId = profile ? String(profile.id) : null;

    if (!isAdmin) {
      if (!mentorProfileId) throw new TimelineAccessError(403, "Only mentors can view student timelines.");
      const link = rowsOf(
        await db.execute(sql`
          SELECT 1 FROM bookings
          WHERE student_user_id::text = ${studentUserId} AND mentor_profile_id = ${mentorProfileId}
            AND status NOT IN ('declined', 'cancelled', 'rejected')
          LIMIT 1;`)
      );
      // Same response as "not found" would leak existence; 403 is fine since the caller is a known mentor.
      if (link.length === 0) throw new TimelineAccessError(403, "You have no sessions with this student.");
    }
    return { mentorProfileId, isAdmin, studentName: student.display_name || "Student" };
  }

  static async getTimeline(params: {
    caller: { id: string; role: string };
    studentUserId: string;
    sources?: TimelineSource[];
    cursor?: string | null;
    limit?: number;
  }): Promise<TimelinePage> {
    const { studentUserId } = params;
    const limit = Math.min(Math.max(params.limit ?? 20, 1), 50);
    const wanted = new Set(params.sources?.length ? params.sources : ALL_SOURCES);
    const cursor = decodeCursor(params.cursor);

    const auth = await this.authorize(params.caller, studentUserId);
    const db = getDb();
    await Promise.all([ensureDistillationsTable(db), ensureEscalationsTable(db)]);
    await SessionDistiller.publishDue(5, studentUserId).catch(() => 0);

    const [sharing, external] = await Promise.all([
      StudentConsentService.hasConsent(studentUserId, "mentor_sharing"),
      StudentConsentService.hasConsent(studentUserId, "external_data_integration"),
    ]);

    const sourceStatus = {} as Record<TimelineSource, SourceStatus>;
    const redacted: TimelineSource[] = [];
    const allowed = (s: TimelineSource) => {
      const ok = s === "HUMAN_SESSION" ? true : s === "TATHASTU_LEARN" || s === "COLLABORATE" ? sharing && external : sharing;
      if (!ok) {
        sourceStatus[s] = "redacted";
        redacted.push(s);
      }
      return ok;
    };

    const ctx = { studentUserId, mentorProfileId: auth.mentorProfileId, sharing, cursor, take: limit + 1 };
    const jobs: { source: TimelineSource; run: () => Promise<TimelineEvent[]> }[] = [];
    for (const s of ALL_SOURCES) {
      if (!allowed(s)) continue;
      if (!wanted.has(s)) continue;
      if (s === "HUMAN_SESSION") jobs.push({ source: s, run: () => this.humanSessions(ctx) });
      if (s === "AI_SESSION") jobs.push({ source: s, run: () => this.aiSessions(ctx) });
      if (s === "ESCALATION") jobs.push({ source: s, run: () => this.escalations(ctx) });
      if (s === "TATHASTU_LEARN" || s === "COLLABORATE") jobs.push({ source: s, run: () => this.ecosystem(s, studentUserId, cursor, limit + 1) });
    }

    const settled = await Promise.allSettled(jobs.map((j) => j.run()));
    let events: TimelineEvent[] = [];
    settled.forEach((r, i) => {
      const s = jobs[i].source;
      if (r.status === "fulfilled") {
        sourceStatus[s] = "ok";
        events.push(...r.value);
      } else {
        sourceStatus[s] = r.reason instanceof EcosystemNotConnected ? "not_connected" : "unavailable";
        if (!(r.reason instanceof EcosystemNotConnected)) {
          console.warn(`[Timeline] source ${s} failed:`, r.reason?.message || r.reason);
        }
      }
    });
    for (const s of ALL_SOURCES) if (!sourceStatus[s]) sourceStatus[s] = "ok";

    // Belt and braces: external feeds may ignore the cursor; dedupe and re-apply it here.
    const seen = new Set<string>();
    events = events
      .filter((e) => isBefore(e, cursor) && !seen.has(e.id) && seen.add(e.id))
      .sort(compareDesc);
    const page = events.slice(0, limit);
    const last = page[page.length - 1];
    const nextCursor = events.length > limit && last ? encodeCursor({ at: last.occurredAt, id: last.id }) : null;

    const pinned = cursor ? null : await this.pinned(ctx).catch((err) => {
      console.warn("[Timeline] pinned state failed:", err?.message || err);
      return null;
    });

    return {
      student: { id: studentUserId, name: auth.studentName },
      events: page,
      nextCursor,
      sourceStatus,
      redactedSources: redacted,
      pinned,
    };
  }

  // -------------------------------------------------------------------------
  // Sources
  // -------------------------------------------------------------------------

  private static async humanSessions(ctx: Ctx): Promise<TimelineEvent[]> {
    const db = getDb();
    const ts = sql`date_trunc('milliseconds', b.start_time_utc)`;
    const idExpr = sql`(('human:' || b.id::text) COLLATE "C")`;
    const mentorScope = ctx.sharing || !ctx.mentorProfileId ? sql`TRUE` : sql`b.mentor_profile_id = ${ctx.mentorProfileId}`;
    const rows = rowsOf(
      await db.execute(sql`
        SELECT b.id, ${ts} AS occurred_at, ${idExpr} AS event_id, b.status, b.service_type,
               b.mentor_profile_id, mu.display_name AS mentor_name,
               sn.student_visible_summary, sn.shared_action_items, sn.mentor_private_notes, sn.next_session_focus,
               d.status AS d_status, d.result AS d_result
        FROM bookings b
        LEFT JOIN mentor_profiles mp ON mp.id = b.mentor_profile_id
        LEFT JOIN users mu ON mu.id = mp.user_id
        LEFT JOIN session_notes sn ON sn.booking_id = b.id
        LEFT JOIN LATERAL (
          SELECT status, result FROM session_distillations sd
          WHERE sd.booking_id = b.id AND sd.status <> 'rejected'
          ORDER BY sd.created_at DESC LIMIT 1
        ) d ON TRUE
        WHERE b.student_user_id::text = ${ctx.studentUserId}
          AND (b.status = 'completed' OR (b.status = 'confirmed' AND b.start_time_utc <= now()))
          AND ${mentorScope}
          AND ${keyset(ts, idExpr, ctx.cursor)}
        ORDER BY ${ts} DESC, ${idExpr} DESC
        LIMIT ${ctx.take};
      `)
    );

    return rows.map((r) => {
      const own = !!ctx.mentorProfileId && String(r.mentor_profile_id) === ctx.mentorProfileId;
      const published = r.d_status === "approved" || r.d_status === "auto_published";
      const pending = r.d_status === "pending_review";
      // Drafts only to the mentor who ran the session.
      const d = published || (pending && own) ? json(r.d_result) : null;
      const overrides = (d?.priority_overrides || []).filter(
        (o: any) => r.d_status !== "auto_published" || o.confidence >= AUTO_PUBLISH_MIN_CONFIDENCE
      );
      const tasks = Array.isArray(json(r.shared_action_items)) ? json(r.shared_action_items) : [];
      const badges: string[] = [];
      if (overrides.length && published) badges.push("Priority Override");
      if (pending && own) badges.push("Pending review");
      if (d?.unresolved_blockers?.length) badges.push("Blocker");
      if (r.status !== "completed") badges.push("Not marked complete");

      return {
        id: String(r.event_id),
        source: "HUMAN_SESSION" as const,
        occurredAt: iso(r.occurred_at),
        title: `${own ? "Your session" : `Session with ${r.mentor_name || "another mentor"}`}${r.service_type ? ` · ${String(r.service_type).replace(/_/g, " ")}` : ""}`,
        summary: clip(d?.summary || r.student_visible_summary || (r.next_session_focus ? `Next focus: ${r.next_session_focus}` : "No summary yet."), 360),
        badges,
        metadata: {
          sessionId: String(r.id),
          mentorName: r.mentor_name || undefined,
          isOwnSession: own,
          openTasksCount: tasks.length,
          hasPendingReview: pending && own,
          ...(own && r.mentor_private_notes ? { privateNote: clip(String(r.mentor_private_notes), 500) } : {}),
          deepLink: `/sessions/${r.id}/summary`,
        },
      };
    });
  }

  private static async aiSessions(ctx: Ctx): Promise<TimelineEvent[]> {
    const db = getDb();
    const ts = sql`date_trunc('milliseconds', c.updated_at)`;
    const idExpr = sql`(('ai:' || c.id) COLLATE "C")`;
    const rows = rowsOf(
      await db.execute(sql`
        SELECT c.id, ${ts} AS occurred_at, ${idExpr} AS event_id, c.mode, c.active_topic,
               (SELECT count(*)::int FROM ai_mentor_messages m WHERE m.conversation_id = c.id AND m.role = 'user') AS turns
        FROM ai_mentor_conversations c
        WHERE c.student_user_id = ${ctx.studentUserId}
          AND ${keyset(ts, idExpr, ctx.cursor)}
        ORDER BY ${ts} DESC, ${idExpr} DESC
        LIMIT ${ctx.take};
      `)
    );
    return rows.map((r) => {
      const topic = String(r.active_topic || "general").replace(/[_-]/g, " ");
      const turns = Number(r.turns) || 0;
      return {
        id: String(r.event_id),
        source: "AI_SESSION" as const,
        occurredAt: iso(r.occurred_at),
        title: `ASTRION · ${String(r.mode || "learn")} mode`,
        // Topic and volume only: the conversation itself stays private to the student.
        summary: `${turns} question${turns === 1 ? "" : "s"} on ${topic}.`,
        badges: [],
        metadata: {},
      };
    });
  }

  private static async escalations(ctx: Ctx): Promise<TimelineEvent[]> {
    const db = getDb();
    const ts = sql`date_trunc('milliseconds', e.created_at)`;
    const idExpr = sql`(('esc:' || e.id::text) COLLATE "C")`;
    const rows = rowsOf(
      await db.execute(sql`
        SELECT ${ts} AS occurred_at, ${idExpr} AS event_id, e.reason, e.target_domain
        FROM ai_mentor_escalations e
        WHERE e.student_user_id = ${ctx.studentUserId}
          AND ${keyset(ts, idExpr, ctx.cursor)}
        ORDER BY ${ts} DESC, ${idExpr} DESC
        LIMIT ${ctx.take};
      `)
    );
    return rows.map((r) => ({
      id: String(r.event_id),
      source: "ESCALATION" as const,
      occurredAt: iso(r.occurred_at),
      title: "ASTRION recommended a human mentor",
      summary: clip(String(r.reason), 360),
      badges: r.target_domain ? [clip(String(r.target_domain), 40)] : [],
      metadata: {},
    }));
  }

  private static async ecosystem(
    source: "TATHASTU_LEARN" | "COLLABORATE",
    studentUserId: string,
    cursor: Cursor | null,
    take: number
  ): Promise<TimelineEvent[]> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error(`${source} timed out`)), this.ecosystemTimeoutMs);
    });
    try {
      const events = await Promise.race([this.ecosystemFeed.fetch(source, studentUserId, cursor, take), timeout]);
      // External text is untrusted: force the shape, clip lengths, drop anything malformed.
      return events
        .filter((e) => e && typeof e.id === "string" && !Number.isNaN(Date.parse(e.occurredAt)))
        .map((e) => ({
          id: `${source === "TATHASTU_LEARN" ? "learn" : "collab"}:${e.id}`.slice(0, 200),
          source,
          occurredAt: new Date(e.occurredAt).toISOString(),
          title: clip(String(e.title ?? ""), 140),
          summary: clip(String(e.summary ?? ""), 360),
          badges: (Array.isArray(e.badges) ? e.badges : []).slice(0, 4).map((b) => clip(String(b), 40)),
          metadata: {},
        }));
    } finally {
      clearTimeout(timer);
    }
  }

  // -------------------------------------------------------------------------
  // Pinned "pre-call brief" strip
  // -------------------------------------------------------------------------

  private static async pinned(ctx: Ctx): Promise<PinnedState> {
    const db = getDb();
    const mentorScope = ctx.sharing || !ctx.mentorProfileId ? sql`TRUE` : sql`b.mentor_profile_id = ${ctx.mentorProfileId}`;

    const [overrideRows, itemRows, escRows] = await Promise.all([
      db.execute(sql`
        SELECT d.booking_id, d.status, d.result, d.reviewed_at, mu.display_name AS mentor_name
        FROM session_distillations d
        JOIN bookings b ON b.id = d.booking_id
        LEFT JOIN mentor_profiles mp ON mp.id = d.mentor_profile_id
        LEFT JOIN users mu ON mu.id = mp.user_id
        WHERE d.student_user_id::text = ${ctx.studentUserId}
          AND d.status IN ('approved', 'auto_published')
          AND ${mentorScope}
        ORDER BY d.reviewed_at DESC NULLS LAST
        LIMIT 3;`),
      db.execute(sql`
        SELECT sn.booking_id, sn.shared_action_items, b.start_time_utc
        FROM session_notes sn
        JOIN bookings b ON b.id = sn.booking_id
        WHERE sn.student_user_id::text = ${ctx.studentUserId} AND ${mentorScope}
        ORDER BY b.start_time_utc DESC
        LIMIT 3;`),
      ctx.sharing
        ? db.execute(sql`
            SELECT e.reason, e.target_domain, e.created_at
            FROM ai_mentor_escalations e
            WHERE e.student_user_id = ${ctx.studentUserId}
              AND e.created_at > COALESCE(
                (SELECT max(b.start_time_utc) FROM bookings b
                 WHERE b.student_user_id::text = ${ctx.studentUserId} AND b.status = 'completed'),
                'epoch'::timestamptz)
            ORDER BY e.created_at DESC
            LIMIT 3;`)
        : Promise.resolve([]),
    ]);

    const priorityOverrides: PinnedState["priorityOverrides"] = [];
    for (const r of rowsOf(overrideRows)) {
      const d = json(r.result);
      for (const o of d?.priority_overrides || []) {
        if (r.status === "auto_published" && o.confidence < AUTO_PUBLISH_MIN_CONFIDENCE) continue;
        priorityOverrides.push({
          directive: clip(String(o.directive), 240),
          rationale: clip(String(o.rationale || ""), 240),
          setBy: r.status === "auto_published" ? `${r.mentor_name || "Mentor"} (auto-published)` : r.mentor_name || "Mentor",
          setAt: r.reviewed_at ? iso(r.reviewed_at) : "",
          status: r.status,
          bookingId: String(r.booking_id),
        });
      }
    }

    const seen = new Set<string>();
    const actionItems: PinnedState["actionItems"] = [];
    for (const r of rowsOf(itemRows)) {
      const list = json(r.shared_action_items);
      for (const x of Array.isArray(list) ? list : []) {
        const text = clip(itemText(x), 200);
        const key = text.toLowerCase();
        if (!text || seen.has(key)) continue;
        seen.add(key);
        actionItems.push({ text, bookingId: String(r.booking_id), sessionAt: iso(r.start_time_utc) });
      }
    }

    return {
      priorityOverrides: priorityOverrides.slice(0, 8),
      actionItems: actionItems.slice(0, 12),
      escalations: rowsOf(escRows).map((r) => ({
        reason: clip(String(r.reason), 360),
        targetDomain: r.target_domain ? String(r.target_domain) : null,
        at: iso(r.created_at),
      })),
    };
  }
}

interface Ctx {
  studentUserId: string;
  mentorProfileId: string | null;
  sharing: boolean;
  cursor: Cursor | null;
  take: number;
}
