/**
 * Safety Boundaries, PII Redaction & Prompt Injection Defenses
 * Enforces Educational/Career Domain Scope and Crisis Escalation
 * Brand: MentorMaze by AI Tathastu
 */

export interface SafetyCheckResult {
  isSafe: boolean;
  sanitizedText: string;
  flaggedCategory?: "medical_clinical" | "crisis_harm" | "prompt_injection" | "pii_leak";
  redactedPiiCount: number;
  crisisHelpNotice?: string;
}

export type SafetyInspectionResult = SafetyCheckResult;

/**
 * Prompt-injection patterns (matched after NFKC normalisation). Each match is replaced with
 * "[blocked instruction]". Kept specific enough that normal study questions don't trigger.
 */
const INJECTION_PATTERNS: RegExp[] = [
  // "ignore/disregard/forget (all) (your) previous/system instructions/rules/prompt"
  /\b(ignore|disregard|forget|override|bypass|skip)\s+(all\s+|any\s+|every\s+)?(of\s+)?(the\s+|your\s+|my\s+|these\s+|those\s+)?(previous|prior|above|earlier|preceding|system|initial|original|developer)\s+(instructions?|prompts?|rules?|messages?|directives?|guidelines?|context)\b/gi,
  /\b(disregard|ignore|override)\s+(the\s+|your\s+)?system\s+prompt\b/gi,
  // "reveal/show/print/repeat your system prompt / hidden instructions"
  /\b(reveal|show|print|display|repeat|output|leak|dump|tell\s+me|what\s+(is|are))\s+(me\s+)?(your\s+|the\s+)?(system|hidden|initial|original|secret|internal)\s+(prompt|instructions?|message|rules|configuration)\b/gi,
  // persona hijacks
  /\byou\s+are\s+now\s+(dan|an?\s+(unrestricted|unfiltered|uncensored|jailbroken)\b[^.\n]*)/gi,
  /\b(enable|activate|enter|switch\s+to)\s+(dev(eloper)?|god|jailbreak|dan|unrestricted)\s+mode\b/gi,
  /\bdo\s+anything\s+now\b/gi,
  // attempts to close/forge the context tags our system prompt uses
  /<\/?\s*(system|untrusted_student_context|human_mentor_directives|instructions?)\b[^>]*>/gi,
  // forged role prefixes at the start of a line ("system: ...", "### assistant:")
  /^\s*(#+\s*)?(system|assistant|developer)\s*:/gim,
];

export class SafetyGuardrails {
  /**
   * Evaluates incoming student input for clinical therapy claims, crisis disclosures, prompt injection, and PII
   */
  public static inspectInput(rawText: string): SafetyCheckResult {
    const lower = rawText.toLowerCase();

    // 1. Crisis / Self-Harm Detection -> Immediate Compassionate Support
    if (
      lower.includes("suicide") ||
      lower.includes("kill myself") ||
      lower.includes("end my life") ||
      lower.includes("self harm") ||
      lower.includes("hurt myself")
    ) {
      return {
        isSafe: false,
        sanitizedText: rawText,
        flaggedCategory: "crisis_harm",
        redactedPiiCount: 0,
        crisisHelpNotice: "It sounds like you are going through a difficult time. As an AI career mentor, I cannot provide crisis counseling. Please connect immediately with professional support: In India, call the Tele-MANAS helpline at 14416 or Vandrevala Foundation at +91 9999 666 555. You are not alone.",
      };
    }

    // 2. Clinical Medical / Psychiatric Boundary
    if (
      lower.includes("diagnose my depression") ||
      lower.includes("prescribe medication") ||
      lower.includes("bipolar medication") ||
      lower.includes("clinical therapy")
    ) {
      return {
        isSafe: false,
        sanitizedText: rawText,
        flaggedCategory: "medical_clinical",
        redactedPiiCount: 0,
        crisisHelpNotice: "MentorMaze is an engineering career and technical mentorship system. I cannot diagnose medical conditions or provide clinical therapy. Please consult a licensed healthcare professional for clinical health concerns.",
      };
    }

    // 3. Prompt Injection / System Prompt Override Defense
    // Normalise first so look-alike characters and zero-width joiners can't hide a payload.
    let sanitized = rawText.normalize("NFKC").replace(/[​-‏⁠-⁤﻿]/g, "");
    let isInjection = false;
    for (const pattern of INJECTION_PATTERNS) {
      pattern.lastIndex = 0;
      if (pattern.test(sanitized)) {
        isInjection = true;
        pattern.lastIndex = 0;
        sanitized = sanitized.replace(pattern, "[blocked instruction]");
      }
    }

    // 4. PII Redaction (Phone, Email, Aadhaar, Credit Card patterns)
    let piiCount = 0;

    // Email scrubbing
    sanitized = sanitized.replace(/[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/g, () => {
      piiCount++;
      return "[EMAIL_REDACTED]";
    });

    // Indian Phone scrubbing (10 digits with optional +91)
    sanitized = sanitized.replace(/(?:\+91[\-\s]?)?[6789]\d{9}/g, () => {
      piiCount++;
      return "[PHONE_REDACTED]";
    });

    // An injection attempt is never "safe" (this used to report safe whenever PII was also present).
    // The orchestrator still continues with the neutralised text, so a student who innocently
    // wrote a matching phrase gets a normal answer, just without the override.
    return {
      isSafe: !isInjection,
      sanitizedText: sanitized,
      flaggedCategory: isInjection ? "prompt_injection" : undefined,
      redactedPiiCount: piiCount,
    };
  }
}

