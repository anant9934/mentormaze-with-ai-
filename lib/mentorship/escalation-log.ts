/**
 * Persisted record of ASTRION recommending a human mentor.
 *
 * The orchestrator used to compute escalations per reply and forget them, so a mentor
 * could never see "ASTRION sent this student to you, and why". Only the reason and the
 * target domain are stored: never the student's message (raw AI chats stay private).
 */
import { sql } from "drizzle-orm";
import { getDb } from "@/lib/db";

const DDL = `
CREATE TABLE IF NOT EXISTS ai_mentor_escalations (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  student_user_id VARCHAR(64) NOT NULL,
  reason TEXT NOT NULL,
  target_domain VARCHAR(160),
  created_at TIMESTAMPTZ DEFAULT now() NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_ai_escalations_student ON ai_mentor_escalations (student_user_id, created_at DESC)
`;

/** Don't log the same nudge every turn: one per student per window. */
const DEDUPE_HOURS = 6;
let ready = false;

export async function ensureEscalationsTable(db: any = getDb()) {
  if (ready) return;
  for (const stmt of DDL.split(";").map((s) => s.trim()).filter(Boolean)) {
    await db.execute(sql.raw(stmt));
  }
  ready = true;
}

export async function recordEscalation(studentUserId: string, reason: string, targetDomain?: string): Promise<boolean> {
  const db = getDb();
  await ensureEscalationsTable(db);
  const res: any = await db.execute(sql`
    INSERT INTO ai_mentor_escalations (student_user_id, reason, target_domain)
    SELECT ${studentUserId}, ${reason.slice(0, 1000)}, ${targetDomain?.slice(0, 160) ?? null}
    WHERE NOT EXISTS (
      SELECT 1 FROM ai_mentor_escalations
      WHERE student_user_id = ${studentUserId}
        AND created_at > now() - make_interval(hours => ${DEDUPE_HOURS})
    )
    RETURNING id;
  `);
  return (res?.rows || res || []).length > 0;
}
