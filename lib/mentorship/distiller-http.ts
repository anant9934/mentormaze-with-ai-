import { NextResponse } from "next/server";
import { DistillerError } from "@/lib/mentorship/session-distiller";

const STATUS_BY_CODE: Record<DistillerError["code"], number> = {
  BOOKING_NOT_FOUND: 404,
  NOT_FOUND: 404,
  NO_TRANSCRIPT: 422,
  TRANSCRIPT_TOO_LONG: 413,
  CONSENT_REQUIRED: 403,
  LLM_NOT_CONFIGURED: 503,
  LLM_FAILED: 502,
  INVALID_OUTPUT: 502,
  INVALID_STATE: 409,
};

/** Maps distiller errors to HTTP responses with user-readable messages. */
export function distillerErrorResponse(err: unknown) {
  if (err instanceof DistillerError) {
    return NextResponse.json({ success: false, code: err.code, error: err.message }, { status: STATUS_BY_CODE[err.code] });
  }
  console.error("[distill] unexpected error:", err);
  return NextResponse.json({ success: false, error: "Something went wrong with the session summary." }, { status: 500 });
}
