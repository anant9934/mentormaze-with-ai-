"use client";

import React, { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { useParams } from "next/navigation";
import {
  AlertTriangle,
  ArrowRight,
  BookOpen,
  Bot,
  CheckSquare,
  Compass,
  EyeOff,
  Loader2,
  Lock,
  Users,
  Video,
  type LucideIcon,
} from "lucide-react";
import { DashboardLayout } from "@/components/dashboard/dashboard-layout";
import { Banner, EmptyState, LoadingState, PageHeader, SectionCard, SignInRequired } from "@/components/dashboard/dashboard-primitives";
import { useAuth } from "@/lib/auth/context";
import type { PinnedState, SourceStatus, TimelineEvent, TimelineSource } from "@/lib/mentorship/timeline-service";

/**
 * Mentor timeline / 60-second pre-call brief.
 * Everything is rendered as plain text: summaries and synced titles are untrusted input.
 */

const SOURCE_META: Record<TimelineSource, { label: string; icon: LucideIcon; tint: string }> = {
  HUMAN_SESSION: { label: "Human sessions", icon: Video, tint: "bg-forest-900 text-white" },
  AI_SESSION: { label: "ASTRION (AI)", icon: Bot, tint: "bg-sage-100 text-forest-900" },
  ESCALATION: { label: "Escalations", icon: AlertTriangle, tint: "bg-amber-100 text-amber-800" },
  TATHASTU_LEARN: { label: "Tathastu Learn", icon: BookOpen, tint: "bg-sky-100 text-sky-800" },
  COLLABORATE: { label: "Collaborate", icon: Users, tint: "bg-violet-100 text-violet-800" },
};

const FILTERS: { key: "ALL" | TimelineSource; label: string }[] = [
  { key: "ALL", label: "All" },
  { key: "HUMAN_SESSION", label: "Human sessions" },
  { key: "AI_SESSION", label: "ASTRION (AI)" },
  { key: "TATHASTU_LEARN", label: "Tathastu Learn" },
  { key: "COLLABORATE", label: "Collaborate" },
];

interface PageData {
  student: { id: string; name: string };
  events: TimelineEvent[];
  nextCursor: string | null;
  sourceStatus: Record<TimelineSource, SourceStatus>;
  redactedSources: TimelineSource[];
  pinned: PinnedState | null;
}

function relativeTime(isoStr: string): string {
  const diff = Date.now() - new Date(isoStr).getTime();
  const abs = Math.abs(diff);
  const units: [number, Intl.RelativeTimeFormatUnit][] = [
    [60_000, "second"],
    [3_600_000, "minute"],
    [86_400_000, "hour"],
    [604_800_000, "day"],
    [2_629_800_000, "week"],
    [31_557_600_000, "month"],
    [Infinity, "year"],
  ];
  const div: Record<string, number> = { second: 1000, minute: 60_000, hour: 3_600_000, day: 86_400_000, week: 604_800_000, month: 2_629_800_000, year: 31_557_600_000 };
  const unit = units.find(([max]) => abs < max)![1];
  return new Intl.RelativeTimeFormat(undefined, { numeric: "auto" }).format(-Math.round(diff / div[unit]), unit);
}

export default function StudentTimelinePage() {
  const { studentId } = useParams() as { studentId: string };
  const { user, isLoading: authLoading } = useAuth();
  const [filter, setFilter] = useState<"ALL" | TimelineSource>("ALL");
  const [data, setData] = useState<PageData | null>(null);
  const [pinned, setPinned] = useState<PinnedState | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const fetchPage = useCallback(
    async (cursor?: string | null) => {
      const qs = new URLSearchParams({ limit: "20" });
      if (filter !== "ALL") qs.set("sources", filter === "AI_SESSION" ? "AI_SESSION,ESCALATION" : filter);
      if (cursor) qs.set("cursor", cursor);
      const res = await fetch(`/api/mentor/students/${encodeURIComponent(studentId)}/timeline?${qs}`, { credentials: "same-origin" });
      const json = await res.json().catch(() => ({}));
      if (!res.ok || !json.success) throw new Error(json.error || `Couldn't load the timeline (HTTP ${res.status}).`);
      return json as PageData;
    },
    [studentId, filter]
  );

  useEffect(() => {
    if (authLoading || !user) {
      if (!authLoading) setLoading(false);
      return;
    }
    let cancelled = false;
    setLoading(true);
    setError(null);
    fetchPage()
      .then((d) => {
        if (cancelled) return;
        setData(d);
        if (d.pinned) setPinned(d.pinned);
      })
      .catch((e) => !cancelled && setError(e.message))
      .finally(() => !cancelled && setLoading(false));
    return () => {
      cancelled = true;
    };
  }, [user, authLoading, fetchPage]);

  const loadMore = async () => {
    if (!data?.nextCursor) return;
    setLoadingMore(true);
    try {
      const next = await fetchPage(data.nextCursor);
      setData({ ...next, events: [...data.events, ...next.events.filter((e) => !data.events.some((x) => x.id === e.id))] });
    } catch (e: any) {
      setError(e.message);
    } finally {
      setLoadingMore(false);
    }
  };

  if (!authLoading && !user) {
    return (
      <DashboardLayout role="mentor">
        <SignInRequired redirect={`/mentor/students/${studentId}`} message="Sign in with your mentor account to see this student's timeline." />
      </DashboardLayout>
    );
  }

  const ecosystemDown = data
    ? (["TATHASTU_LEARN", "COLLABORATE"] as TimelineSource[]).filter((s) => data.sourceStatus[s] === "unavailable")
    : [];
  const notConnected = data
    ? (["TATHASTU_LEARN", "COLLABORATE"] as TimelineSource[]).filter((s) => data.sourceStatus[s] === "not_connected")
    : [];

  return (
    <DashboardLayout role="mentor">
      <div className="max-w-4xl mx-auto space-y-6">
        <PageHeader
          eyebrow={<span className="badge-match text-[10px]">Pre-call brief</span>}
          title={data?.student.name || "Student timeline"}
          subtitle="What's steering this student right now, then everything that happened, newest first."
          actions={
            <Link href="/mentor/dashboard" className="btn-secondary min-h-[40px] text-xs py-2 px-3 inline-flex items-center gap-1.5">
              Back to dashboard
            </Link>
          }
        />

        {error && <Banner tone="error">{error}</Banner>}

        {loading && !data ? (
          <LoadingState label="Building the brief…" />
        ) : data ? (
          <>
            {pinned && <PinnedStrip pinned={pinned} sharingOff={data.redactedSources.includes("AI_SESSION")} />}

            {data.redactedSources.length > 0 && (
              <div className="flex items-start gap-2 rounded-2xl border border-ink-200 bg-ink-50 px-4 py-3 text-xs text-ink-700">
                <EyeOff className="w-4 h-4 mt-0.5 flex-shrink-0" />
                <span>
                  The student hasn&apos;t enabled sharing for: {data.redactedSources.map((s) => SOURCE_META[s].label).join(", ")}.
                  {data.redactedSources.includes("AI_SESSION") && " You only see your own sessions with them."}
                </span>
              </div>
            )}

            <div className="flex flex-wrap gap-2" role="tablist" aria-label="Filter timeline">
              {FILTERS.map((f) => (
                <button
                  key={f.key}
                  role="tab"
                  aria-selected={filter === f.key}
                  onClick={() => setFilter(f.key)}
                  className={`min-h-[36px] rounded-full px-3.5 text-xs font-semibold transition-colors ${
                    filter === f.key ? "bg-forest-900 text-white" : "bg-white border border-ink-200 text-ink-700 hover:bg-sage-50"
                  }`}
                >
                  {f.label}
                </button>
              ))}
            </div>

            {(ecosystemDown.length > 0 || (notConnected.length > 0 && filter !== "ALL" && notConnected.includes(filter as TimelineSource))) && (
              <p className="text-[11px] text-ink-500">
                {ecosystemDown.length > 0
                  ? "Learn/Collaborate sync unavailable right now; showing MentorMaze activity only."
                  : "Tathastu Learn and Collaborate aren't connected to MentorMaze yet."}
              </p>
            )}

            <ol className={`space-y-3 transition-opacity ${loading ? "opacity-60" : ""}`}>
              {data.events.length === 0 ? (
                <EmptyState>Nothing here yet.</EmptyState>
              ) : (
                data.events.map((e) => <EventCard key={e.id} event={e} />)
              )}
            </ol>

            {data.nextCursor && (
              <div className="flex justify-center">
                <button onClick={loadMore} disabled={loadingMore} className="btn-secondary min-h-[40px] text-xs py-2 px-4 inline-flex items-center gap-1.5">
                  {loadingMore && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                  Load older
                </button>
              </div>
            )}
          </>
        ) : null}
      </div>
    </DashboardLayout>
  );
}

function PinnedStrip({ pinned, sharingOff }: { pinned: PinnedState; sharingOff: boolean }) {
  return (
    <div className="space-y-3">
      {pinned.escalations.length > 0 && (
        <div className="rounded-2xl border border-amber-300 bg-amber-50 px-4 py-3">
          <p className="text-xs font-bold text-amber-900 flex items-center gap-1.5">
            <AlertTriangle className="w-4 h-4" /> ASTRION escalated this student to a human mentor
          </p>
          <ul className="mt-1.5 space-y-1">
            {pinned.escalations.map((e, i) => (
              <li key={i} className="text-xs text-amber-900">
                {e.reason} <span className="text-amber-700">· {relativeTime(e.at)}</span>
              </li>
            ))}
          </ul>
        </div>
      )}

      <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
        <SectionCard icon={Compass} title="Steering ASTRION now">
          {pinned.priorityOverrides.length === 0 ? (
            <p className="text-xs text-ink-500">No approved mentor directives. ASTRION is following its own plan.</p>
          ) : (
            <ul className="space-y-2.5">
              {pinned.priorityOverrides.map((o, i) => (
                <li key={i} className="text-xs">
                  <p className="font-semibold text-ink-950">{o.directive}</p>
                  {o.rationale && <p className="text-ink-600">{o.rationale}</p>}
                  <p className="text-[11px] text-ink-500">
                    {o.setBy}
                    {o.setAt ? ` · ${relativeTime(o.setAt)}` : ""}
                  </p>
                </li>
              ))}
            </ul>
          )}
        </SectionCard>

        <SectionCard icon={CheckSquare} title="Ask about: recent action items">
          {pinned.actionItems.length === 0 ? (
            <p className="text-xs text-ink-500">No action items from recent sessions.</p>
          ) : (
            <ul className="space-y-1.5">
              {pinned.actionItems.map((a, i) => (
                <li key={i} className="text-xs text-ink-800 flex gap-2">
                  <span className="mt-1.5 w-1.5 h-1.5 rounded-full bg-forest-800 flex-shrink-0" />
                  <span>
                    {a.text} <span className="text-ink-400">· {relativeTime(a.sessionAt)}</span>
                  </span>
                </li>
              ))}
            </ul>
          )}
        </SectionCard>
      </div>
      {sharingOff && <p className="text-[11px] text-ink-500">Directives and tasks shown are from your own sessions only.</p>}
    </div>
  );
}

function EventCard({ event }: { event: TimelineEvent }) {
  const meta = SOURCE_META[event.source];
  const Icon = meta.icon;
  return (
    <li className="card-warm bg-white rounded-2xl p-4 shadow-card flex gap-3">
      <div className={`w-9 h-9 rounded-xl flex items-center justify-center flex-shrink-0 ${meta.tint}`}>
        <Icon className="w-4 h-4" />
      </div>
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-baseline gap-x-2">
          <h3 className="text-sm font-bold text-ink-950">{event.title}</h3>
          <time dateTime={event.occurredAt} title={new Date(event.occurredAt).toLocaleString()} className="text-[11px] text-ink-500">
            {relativeTime(event.occurredAt)}
          </time>
        </div>
        <p className="text-xs text-ink-700 mt-1 line-clamp-3">{event.summary}</p>

        {(event.badges.length > 0 || event.metadata.openTasksCount) && (
          <div className="flex flex-wrap gap-1.5 mt-2">
            {event.badges.map((b) => (
              <span
                key={b}
                className={`text-[10px] font-semibold rounded-full px-2 py-0.5 ${
                  b === "Pending review" || b === "Blocker" ? "bg-amber-100 text-amber-800" : "bg-sage-100 text-forest-900"
                }`}
              >
                {b}
              </span>
            ))}
            {!!event.metadata.openTasksCount && (
              <span className="text-[10px] font-semibold rounded-full px-2 py-0.5 bg-ink-100 text-ink-700">
                {event.metadata.openTasksCount} action item{event.metadata.openTasksCount === 1 ? "" : "s"}
              </span>
            )}
          </div>
        )}

        {event.metadata.privateNote && (
          <p className="mt-2 text-[11px] text-ink-600 flex gap-1.5">
            <Lock className="w-3 h-3 mt-0.5 flex-shrink-0" />
            <span>
              <span className="font-semibold">Your private note:</span> {event.metadata.privateNote}
            </span>
          </p>
        )}

        {event.metadata.deepLink && (
          <Link href={event.metadata.deepLink} className="mt-2 text-xs font-semibold text-forest-800 hover:underline inline-flex items-center gap-1">
            {event.metadata.hasPendingReview ? "Review summary" : "Open summary"} <ArrowRight className="w-3.5 h-3.5" />
          </Link>
        )}
      </div>
    </li>
  );
}
