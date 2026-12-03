import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { getDb, initializeDatabaseSchema } from "@/lib/db";
import { sql } from "drizzle-orm";
import crypto from "crypto";
import { NextRequest } from "next/server";
import { StudentConsentService } from "@/lib/ai-mentor/student-consent-service";
import { ensureDistillationsTable } from "@/lib/mentorship/session-distiller";
import { ensureEscalationsTable, recordEscalation } from "@/lib/mentorship/escalation-log";
import { TimelineService, decodeCursor, type TimelineEvent } from "@/lib/mentorship/timeline-service";
import { GET as timelineGet } from "@/app/api/mentor/students/[studentId]/timeline/route";

const rows = (r: any) => (r?.rows ?? r) as any[];
const DAY = 86_400_000;

describe("Mentor Timeline", () => {
  let S: string, A: string, B: string, C: string;
  let profA: string, profB: string, profC: string;
  let tA: string, tC: string, tS: string;
  const realFeed = TimelineService.ecosystemFeed;
  const realTimeout = TimelineService.ecosystemTimeoutMs;

  const asA = () => ({ id: A, role: "mentor" });
  const asB = () => ({ id: B, role: "mentor" });
  const req = (token: string) =>
    new NextRequest(`http://x/api/mentor/students/${S}/timeline`, {
      headers: { authorization: `Bearer ${token}`, cookie: `mm_session_token=${token}` },
    });

  beforeAll(async () => {
    await initializeDatabaseSchema();
    const db = getDb();
    await ensureDistillationsTable(db);
    await ensureEscalationsTable(db);
    const tag = crypto.randomBytes(4).toString("hex");

    const u = rows(
      await db.execute(sql`
        INSERT INTO users (email, password_hash, display_name, role, account_status) VALUES
          (${`tl_s_${tag}@x.com`}, 'x', 'TL Student', 'student', 'active'),
          (${`tl_a_${tag}@x.com`}, 'x', 'Mentor Asha', 'mentor', 'active'),
          (${`tl_b_${tag}@x.com`}, 'x', 'Mentor Bilal', 'mentor', 'active'),
          (${`tl_c_${tag}@x.com`}, 'x', 'Mentor Chen', 'mentor', 'active')
        RETURNING id, email;`)
    );
    const by = (p: string) => u.find((r) => r.email.startsWith(p)).id;
    [S, A, B, C] = [by("tl_s_"), by("tl_a_"), by("tl_b_"), by("tl_c_")];

    const mp = rows(
      await db.execute(sql`
        INSERT INTO mentor_profiles (user_id, headline, bio, organization, "current_role", years_of_experience, verification_status) VALUES
          (${A}, 'A', 'bio', 'Org', 'Eng', 5, 'approved'),
          (${B}, 'B', 'bio', 'Org', 'Eng', 5, 'approved'),
          (${C}, 'C', 'bio', 'Org', 'Eng', 5, 'approved')
        RETURNING id, user_id;`)
    );
    const prof = (uid: string) => String(mp.find((r) => r.user_id === uid).id);
    [profA, profB, profC] = [prof(A), prof(B), prof(C)];

    const token = async (uid: string) => {
      const raw = crypto.randomBytes(32).toString("hex");
      await db.execute(sql`
        INSERT INTO user_sessions (user_id, token, expires_at, user_agent, ip_address)
        VALUES (${uid}, ${crypto.createHash("sha256").update(raw).digest("hex")}, ${new Date(Date.now() + DAY).toISOString()}, 'timeline-test', '127.0.0.1');`);
      return raw;
    };
    [tA, tC, tS] = [await token(A), await token(C), await token(S)];

    const booking = async (profile: string, daysAgo: number) =>
      String(
        rows(
          await db.execute(sql`
            INSERT INTO bookings (student_user_id, mentor_profile_id, service_type, session_duration_minutes, start_time_utc, end_time_utc, status, price_inr)
            VALUES (${S}, ${profile}, '1on1_mentorship', 60, ${new Date(Date.now() - daysAgo * DAY).toISOString()},
                    ${new Date(Date.now() - daysAgo * DAY + 3600000).toISOString()}, 'completed', 249)
            RETURNING id;`)
        )[0].id
      );
    const a1 = await booking(profA, 10);
    const a2 = await booking(profA, 5);
    const b1 = await booking(profB, 3);

    await db.execute(sql`
      INSERT INTO session_notes (booking_id, mentor_profile_id, student_user_id, student_visible_summary, shared_action_items, mentor_private_notes) VALUES
        (${a1}, ${profA}, ${S}, 'A1 summary', '["Build a rate limiter"]'::jsonb, 'A-SECRET note'),
        (${a2}, ${profA}, ${S}, 'A2 summary', '["Read caching chapter"]'::jsonb, NULL),
        (${b1}, ${profB}, ${S}, 'B1 summary', '["Mock interview"]'::jsonb, 'B-SECRET note');`);

    const result = (summary: string, conf: number) =>
      JSON.stringify({
        summary,
        key_points: [],
        priority_overrides: [{ directive: `${summary} directive`, rationale: "r", evidence_quote: "x y", confidence: conf }],
        tasks: [],
        strengths: [],
        development_gaps: [],
        unresolved_blockers: [],
        next_session_focus: null,
      });
    await db.execute(sql`
      INSERT INTO session_distillations (booking_id, student_user_id, mentor_profile_id, status, source, model, result, auto_publish_at, reviewed_at) VALUES
        (${b1}, ${S}, ${profB}, 'pending_review', 'mentor_text', 'stub', ${result("B-DRAFT", 0.9)}::jsonb, now() + interval '1 day', NULL),
        (${a2}, ${S}, ${profA}, 'approved', 'mentor_text', 'stub', ${result("Pause LeetCode", 0.95)}::jsonb, now(), now());`);

    await db.execute(sql`
      INSERT INTO ai_mentor_conversations (id, student_user_id, title, mode, active_topic) VALUES (${`conv-${tag}`}, ${S}, 'MY-PRIVATE-TITLE', 'learn', 'system_design');`);
    await db.execute(sql`
      INSERT INTO ai_mentor_messages (id, conversation_id, role, content) VALUES (${`msg-${tag}`}, ${`conv-${tag}`}, 'user', 'MY-PRIVATE-CHAT');`);

    expect(await recordEscalation(S, "Imminent interview: needs a human mock", "System Design")).toBe(true);
    expect(await recordEscalation(S, "duplicate within window", null as any)).toBe(false);

    await StudentConsentService.grantConsent(S, "mentor_sharing");
    await StudentConsentService.grantConsent(S, "external_data_integration");
  });

  afterAll(() => {
    TimelineService.ecosystemFeed = realFeed;
    TimelineService.ecosystemTimeoutMs = realTimeout;
  });

  it("route: mentor with no booking gets 403, students get 403, own mentor gets 200", async () => {
    expect((await timelineGet(req(tC), { params: { studentId: S } })).status).toBe(403);
    expect((await timelineGet(req(tS), { params: { studentId: S } })).status).toBe(403);
    const ok = await timelineGet(req(tA), { params: { studentId: S } });
    expect(ok.status).toBe(200);
    expect(ok.headers.get("cache-control")).toContain("no-store");
  });

  it("never leaks another mentor's private notes or unapproved drafts", async () => {
    const page = await TimelineService.getTimeline({ caller: asA(), studentUserId: S, limit: 50 });
    const blob = JSON.stringify(page);
    expect(blob).toContain("A-SECRET");
    expect(blob).not.toContain("B-SECRET");
    expect(blob).not.toContain("B-DRAFT");
    expect(blob).not.toContain("MY-PRIVATE-CHAT");
    expect(blob).not.toContain("MY-PRIVATE-TITLE");

    // B ran that session, so B sees its own draft and own note, but not A's note.
    const pageB = JSON.stringify(await TimelineService.getTimeline({ caller: asB(), studentUserId: S, limit: 50 }));
    expect(pageB).toContain("B-DRAFT");
    expect(pageB).toContain("B-SECRET");
    expect(pageB).not.toContain("A-SECRET");
  });

  it("pinned strip: approved directives, recent action items, unresolved escalation", async () => {
    const { pinned, sourceStatus } = await TimelineService.getTimeline({ caller: asA(), studentUserId: S });
    expect(pinned!.priorityOverrides.map((o) => o.directive)).toEqual(["Pause LeetCode directive"]);
    expect(pinned!.priorityOverrides[0].setBy).toBe("Mentor Asha");
    expect(pinned!.actionItems.map((a) => a.text)).toEqual(
      expect.arrayContaining(["Build a rate limiter", "Read caching chapter", "Mock interview"])
    );
    expect(pinned!.escalations[0].reason).toContain("Imminent interview");
    expect(sourceStatus.TATHASTU_LEARN).toBe("not_connected");
  });

  it("degrades gracefully when the ecosystem feed hangs", async () => {
    TimelineService.ecosystemTimeoutMs = 50;
    TimelineService.ecosystemFeed = { fetch: () => new Promise(() => {}) };
    const res = await timelineGet(req(tA), { params: { studentId: S } });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.sourceStatus.TATHASTU_LEARN).toBe("unavailable");
    expect(body.events.some((e: TimelineEvent) => e.source === "HUMAN_SESSION")).toBe(true);
  });

  it("sorts strictly descending across sources with no duplicates across cursor pages", async () => {
    // Feed ignores the cursor on purpose and returns ties: the service must still page correctly.
    const tie = new Date(Date.now() - 4 * DAY).toISOString();
    const ext = Array.from({ length: 9 }, (_, i) => ({
      id: `e${i}`,
      occurredAt: i < 4 ? tie : new Date(Date.now() - (i + 0.5) * DAY).toISOString(),
      title: `<img src=x onerror=alert(1)> ${i}`,
      summary: "s",
      badges: [],
    }));
    TimelineService.ecosystemTimeoutMs = 1000;
    TimelineService.ecosystemFeed = { fetch: async () => ext as any };

    const all = (await TimelineService.getTimeline({ caller: asA(), studentUserId: S, limit: 50 })).events;
    const paged: TimelineEvent[] = [];
    let cursor: string | null = null;
    for (let i = 0; i < 20; i++) {
      const p = await TimelineService.getTimeline({ caller: asA(), studentUserId: S, limit: 4, cursor });
      paged.push(...p.events);
      cursor = p.nextCursor;
      if (!cursor) break;
      expect(decodeCursor(cursor)).not.toBeNull();
    }
    expect(paged.map((e) => e.id)).toEqual(all.map((e) => e.id));
    expect(new Set(paged.map((e) => e.id)).size).toBe(paged.length);
    for (let i = 1; i < paged.length; i++) {
      const [a, b] = [paged[i - 1], paged[i]];
      expect(a.occurredAt > b.occurredAt || (a.occurredAt === b.occurredAt && a.id > b.id)).toBe(true);
    }
    expect(all.filter((e) => e.source === "TATHASTU_LEARN")).toHaveLength(9);
    expect(all.filter((e) => e.source === "COLLABORATE")).toHaveLength(9); // same stub serves both
  });

  it("source filter returns only the requested sources", async () => {
    const p = await TimelineService.getTimeline({ caller: asA(), studentUserId: S, sources: ["AI_SESSION"] });
    expect(p.events.length).toBeGreaterThan(0);
    expect(p.events.every((e) => e.source === "AI_SESSION")).toBe(true);
  });

  it("revoking mentor_sharing strips AI, escalation, ecosystem and other mentors' sessions", async () => {
    await StudentConsentService.revokeConsent(S, "mentor_sharing");
    const p = await TimelineService.getTimeline({ caller: asA(), studentUserId: S, limit: 50 });
    expect(p.redactedSources).toEqual(expect.arrayContaining(["AI_SESSION", "ESCALATION", "TATHASTU_LEARN", "COLLABORATE"]));
    expect(p.events.every((e) => e.source === "HUMAN_SESSION" && e.metadata.isOwnSession)).toBe(true);
    expect(JSON.stringify(p)).not.toContain("B1 summary");
    expect(p.pinned!.escalations).toEqual([]);
    expect(p.pinned!.actionItems.map((a) => a.text)).not.toContain("Mock interview");
    await StudentConsentService.grantConsent(S, "mentor_sharing");
  });

  it("an escalation counts as resolved once a later session is completed", async () => {
    const db = getDb();
    await db.execute(sql`UPDATE ai_mentor_escalations SET created_at = now() - interval '20 days' WHERE student_user_id = ${S}`);
    const p = await TimelineService.getTimeline({ caller: asA(), studentUserId: S });
    expect(p.pinned!.escalations).toEqual([]);
    const hist = await TimelineService.getTimeline({ caller: asA(), studentUserId: S, sources: ["ESCALATION"] });
    expect(hist.events).toHaveLength(1); // still in history
    expect(profC).toBeTruthy();
  });
});
