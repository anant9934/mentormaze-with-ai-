"use client";

import React, { useCallback, useEffect, useState } from "react";
import {
  AlertTriangle,
  CheckCircle2,
  ClipboardList,
  Compass,
  Loader2,
  Quote,
  Sparkles,
  Target,
  ThumbsUp,
  TrendingDown,
  X,
} from "lucide-react";
import { Banner, EmptyState, LoadingState, SectionCard } from "@/components/dashboard/dashboard-primitives";

const AUTO_PUBLISH_MIN_CONFIDENCE = 0.8;

interface Distillation {
  summary: string;
  key_points: string[];
  priority_overrides: { directive: string; rationale: string; evidence_quote: string; confidence: number }[];
  tasks: { title: string; owner: "student" | "mentor"; due: string | null; evidence_quote: string }[];
  strengths: string[];
  development_gaps: string[];
  unresolved_blockers: string[];
  next_session_focus: string | null;
}

interface DistillationRecord {
  id: string;
  status: "pending_review" | "approved" | "auto_published" | "rejected";
  source: "transcript" | "mentor_text";
  model: string;
  result: Distillation;
  droppedUngrounded: number;
  autoPublishAt: string;
  createdAt: string;
}

const STATUS_LABEL: Record<DistillationRecord["status"], { text: string; cls: string }> = {
  pending_review: { text: "Awaiting your review", cls: "bg-amber-50 text-amber-800 border-amber-200" },
  approved: { text: "Approved & shared", cls: "bg-emerald-50 text-emerald-800 border-emerald-200" },
  auto_published: { text: "Auto-published", cls: "bg-emerald-50 text-emerald-800 border-emerald-200" },
  rejected: { text: "Rejected", cls: "bg-red-50 text-red-700 border-red-200" },
};

export function SessionDistillationPanel({
  bookingId,
  onRoleResolved,
}: {
  bookingId: string;
  onRoleResolved?: (canReview: boolean) => void;
}) {
  const [rec, setRec] = useState<DistillationRecord | null>(null);
  const [canReview, setCanReview] = useState(false);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState<null | "generate" | "approve" | "reject">(null);
  const [error, setError] = useState<string | null>(null);
  const [text, setText] = useState("");

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetch(`/api/sessions/${bookingId}/distill`, { credentials: "same-origin" });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(json.error || `Couldn't load the session summary (HTTP ${res.status}).`);
      setRec(json.distillation);
      const reviewer = Boolean(json.canReview);
      setCanReview(reviewer);
      onRoleResolved?.(reviewer);
    } catch (e: any) {
      setError(e.message);
    } finally {
      setLoading(false);
    }
  }, [bookingId, onRoleResolved]);

  useEffect(() => {
    load();
  }, [load]);

  const generate = async () => {
    setBusy("generate");
    setError(null);
    try {
      const res = await fetch(`/api/sessions/${bookingId}/distill`, {
        method: "POST",
        credentials: "same-origin",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(text.trim() ? { transcriptText: text } : {}),
      });
      const json = await res.json().catch(() => ({}));
      if (res.status === 403 && !json.code) {
        setCanReview(false);
        throw new Error(json.error || "Only the session's mentor can generate a summary.");
      }
      if (!res.ok) throw new Error(json.error || `Couldn't generate the summary (HTTP ${res.status}).`);
      setRec(json.distillation);
      setCanReview(true);
      setText("");
    } catch (e: any) {
      setError(e.message);
    } finally {
      setBusy(null);
    }
  };

  const review = async (action: "approve" | "reject") => {
    setBusy(action);
    setError(null);
    try {
      const res = await fetch(`/api/sessions/${bookingId}/distill/review`, {
        method: "POST",
        credentials: "same-origin",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(json.error || `Couldn't ${action} the summary.`);
      setRec(json.distillation);
    } catch (e: any) {
      setError(e.message);
    } finally {
      setBusy(null);
    }
  };

  if (loading) return <LoadingState label="Loading session summary…" />;

  const showGenerator = canReview && (!rec || rec.status === "rejected");
  const d = rec?.result;

  return (
    <div className="space-y-6">
      {error && <Banner tone="error">{error}</Banner>}

      {/* Student view before anything is published */}
      {!canReview && !rec && (
        <EmptyState>Your mentor hasn&apos;t shared a summary for this session yet. You&apos;ll be notified when they do.</EmptyState>
      )}

      {/* Mentor: generate */}
      {showGenerator && (
        <SectionCard icon={Sparkles} title="Generate session summary">
          <p className="text-xs text-ink-600 mb-3">
            Leave this empty to use the recorded call transcript, or paste a transcript or your rough notes. ASTRION extracts a
            summary, tasks and priority directions. Nothing is shared with the student until you approve it (or after 24 hours).
          </p>
          <label htmlFor="distill-text" className="sr-only">
            Transcript or notes
          </label>
          <textarea
            id="distill-text"
            value={text}
            onChange={(e) => setText(e.target.value)}
            rows={8}
            maxLength={60000}
            placeholder={"MENTOR: Pause LeetCode for two weeks and ship a deployed RAG project.\nSTUDENT: Okay, I'll have the demo up by Friday."}
            className="w-full rounded-xl border border-border bg-cream-50 p-3 text-xs text-ink-950 focus:outline-none focus:border-forest-700"
          />
          <div className="mt-3 flex items-center justify-between gap-3">
            <span className="text-[11px] text-ink-500">{text.length.toLocaleString()} / 60,000</span>
            <button
              onClick={generate}
              disabled={busy !== null}
              className="btn-primary min-h-[40px] text-xs py-2 px-4 flex items-center gap-1.5 disabled:opacity-60"
            >
              {busy === "generate" ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Sparkles className="w-3.5 h-3.5" />}
              {busy === "generate" ? "Generating…" : "Generate summary"}
            </button>
          </div>
        </SectionCard>
      )}

      {rec && d && rec.status !== "rejected" && (
        <>
          {/* Status + actions */}
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <span className={`self-start text-[11px] font-semibold px-2.5 py-1 rounded-full border ${STATUS_LABEL[rec.status].cls}`}>
              {canReview ? STATUS_LABEL[rec.status].text : "Shared by your mentor"}
            </span>
            {canReview && rec.status === "pending_review" && (
              <div className="flex items-center gap-2">
                <button
                  onClick={() => review("reject")}
                  disabled={busy !== null}
                  className="btn-secondary min-h-[40px] text-xs py-2 px-3 flex items-center gap-1.5 text-red-600 border-red-200 disabled:opacity-60"
                >
                  {busy === "reject" ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <X className="w-3.5 h-3.5" />}
                  Reject
                </button>
                <button
                  onClick={() => review("approve")}
                  disabled={busy !== null}
                  className="btn-primary min-h-[40px] text-xs py-2 px-4 flex items-center gap-1.5 disabled:opacity-60"
                >
                  {busy === "approve" ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <ThumbsUp className="w-3.5 h-3.5" />}
                  Approve & share
                </button>
              </div>
            )}
          </div>

          {canReview && rec.status === "pending_review" && (
            <p className="text-[11px] text-ink-500 -mt-3">
              If you don&apos;t review it, this summary is shared automatically on{" "}
              {new Date(rec.autoPublishAt).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" })}. Directions
              marked &ldquo;needs approval&rdquo; are only shared if you approve.
              {rec.droppedUngrounded > 0 &&
                ` ${rec.droppedUngrounded} suggested item${rec.droppedUngrounded === 1 ? " was" : "s were"} removed because ${
                  rec.droppedUngrounded === 1 ? "it" : "they"
                } couldn't be matched to anything said in the session.`}
            </p>
          )}

          <SectionCard icon={ClipboardList} title="Summary">
            <p className="text-sm text-ink-800 leading-relaxed">{d.summary}</p>
            {d.key_points.length > 0 && (
              <ul className="mt-3 space-y-1.5">
                {d.key_points.map((p, i) => (
                  <li key={i} className="flex gap-2 text-xs text-ink-700">
                    <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600 flex-shrink-0 mt-0.5" />
                    {p}
                  </li>
                ))}
              </ul>
            )}
          </SectionCard>

          {d.priority_overrides.length > 0 && (
            <SectionCard icon={Compass} title={canReview ? "Priority directions for ASTRION" : "Your mentor's direction"}>
              <ul className="space-y-3">
                {d.priority_overrides.map((o, i) => {
                  const needsApproval = o.confidence < AUTO_PUBLISH_MIN_CONFIDENCE;
                  return (
                    <li key={i} className="p-3.5 rounded-xl bg-cream-50 border border-border">
                      <div className="flex items-start justify-between gap-3">
                        <span className="text-sm font-semibold text-ink-950">{o.directive}</span>
                        {canReview && (
                          <span
                            className={`text-[10px] font-semibold px-2 py-0.5 rounded-full border whitespace-nowrap ${
                              needsApproval ? "bg-amber-50 text-amber-800 border-amber-200" : "bg-emerald-50 text-emerald-800 border-emerald-200"
                            }`}
                          >
                            {needsApproval ? "Needs approval" : `${Math.round(o.confidence * 100)}% confident`}
                          </span>
                        )}
                      </div>
                      {o.rationale && <p className="text-xs text-ink-600 mt-1">{o.rationale}</p>}
                      {canReview && (
                        <p className="text-[11px] text-ink-500 mt-2 flex gap-1.5 italic">
                          <Quote className="w-3 h-3 flex-shrink-0 mt-0.5" />
                          {o.evidence_quote}
                        </p>
                      )}
                    </li>
                  );
                })}
              </ul>
            </SectionCard>
          )}

          {d.tasks.length > 0 && (
            <SectionCard icon={Target} title="Action items">
              <ul className="space-y-2">
                {d.tasks.map((t, i) => (
                  <li key={i} className="p-3 rounded-xl bg-white border border-border flex items-start justify-between gap-3 text-xs">
                    <div>
                      <span className="font-semibold text-ink-950">{t.title}</span>
                      {canReview && <p className="text-[11px] text-ink-500 italic mt-1">&ldquo;{t.evidence_quote}&rdquo;</p>}
                    </div>
                    <div className="text-right flex-shrink-0">
                      <span className="block text-[10px] uppercase tracking-wider text-ink-500">{t.owner}</span>
                      {t.due && <span className="block text-[10px] text-ink-700">Due {t.due}</span>}
                    </div>
                  </li>
                ))}
              </ul>
            </SectionCard>
          )}

          {(d.strengths.length > 0 || d.development_gaps.length > 0) && (
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              {d.strengths.length > 0 && (
                <SectionCard icon={CheckCircle2} title="Strengths">
                  <ul className="space-y-1.5 text-xs text-ink-700 list-disc pl-4">
                    {d.strengths.map((s, i) => (
                      <li key={i}>{s}</li>
                    ))}
                  </ul>
                </SectionCard>
              )}
              {d.development_gaps.length > 0 && (
                <SectionCard icon={TrendingDown} title="Areas to develop">
                  <ul className="space-y-1.5 text-xs text-ink-700 list-disc pl-4">
                    {d.development_gaps.map((s, i) => (
                      <li key={i}>{s}</li>
                    ))}
                  </ul>
                </SectionCard>
              )}
            </div>
          )}

          {(d.unresolved_blockers.length > 0 || d.next_session_focus) && (
            <SectionCard icon={AlertTriangle} title="For next time">
              {d.next_session_focus && (
                <p className="text-xs text-ink-800 mb-2">
                  <span className="font-semibold">Next session focus:</span> {d.next_session_focus}
                </p>
              )}
              {d.unresolved_blockers.length > 0 && (
                <ul className="space-y-1.5 text-xs text-ink-700 list-disc pl-4">
                  {d.unresolved_blockers.map((b, i) => (
                    <li key={i}>{b}</li>
                  ))}
                </ul>
              )}
            </SectionCard>
          )}
        </>
      )}

      {canReview && rec?.status === "rejected" && (
        <p className="text-[11px] text-ink-500">The previous summary was rejected. Generate a new one above.</p>
      )}
    </div>
  );
}
