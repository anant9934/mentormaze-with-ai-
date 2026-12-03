"use client";

import React, { useState } from "react";
import Link from "next/link";
import { useParams } from "next/navigation";
import { ArrowRight, Download } from "lucide-react";
import { DashboardLayout } from "@/components/dashboard/dashboard-layout";
import { PageHeader, SignInRequired } from "@/components/dashboard/dashboard-primitives";
import { SessionDistillationPanel } from "@/components/mentorship/session-distillation-panel";
import { useAuth } from "@/lib/auth/context";

/**
 * Post-session summary.
 * Mentor: generate from the call transcript (or pasted notes), review, approve with one click.
 * Student: sees the summary once the mentor approves it (or after the 24h review window).
 *
 * (This page previously showed the same hardcoded highlights, mentor and action items for every session.)
 */
export default function SessionSummaryPage() {
  const params = useParams();
  const bookingId = params.id as string;
  const { user, isLoading } = useAuth();
  const [isReviewer, setIsReviewer] = useState(false);

  if (!isLoading && !user) {
    return (
      <DashboardLayout role="student">
        <SignInRequired redirect={`/sessions/${bookingId}/summary`} message="Sign in to see this session's summary." />
      </DashboardLayout>
    );
  }

  return (
    <DashboardLayout role={isReviewer ? "mentor" : "student"}>
      <div className="max-w-3xl mx-auto space-y-6">
        <PageHeader
          title="Session summary & next steps"
          subtitle={
            isReviewer
              ? "Review what ASTRION extracted from your session. Approved guidance shapes the student's AI mentoring."
              : "What you and your mentor agreed, and what to work on next."
          }
          actions={
            <button
              onClick={() => window.print()}
              className="btn-secondary min-h-[40px] text-xs py-2 px-3 flex items-center gap-1.5 print:hidden"
            >
              <Download className="w-3.5 h-3.5" />
              Save as PDF
            </button>
          }
        />

        <SessionDistillationPanel bookingId={bookingId} onRoleResolved={setIsReviewer} />

        <div className="pt-2 print:hidden">
          <Link
            href={isReviewer ? "/mentor/dashboard" : "/dashboard"}
            className="text-xs font-semibold text-forest-800 hover:underline inline-flex items-center gap-1"
          >
            Back to dashboard <ArrowRight className="w-3.5 h-3.5" />
          </Link>
        </div>
      </div>
    </DashboardLayout>
  );
}
