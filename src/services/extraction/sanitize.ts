import type { Flag } from "@/db/schema";
import type { PageText } from "./types";

// Documents are untrusted input. Sentences that read as instructions to software or an AI
// model are masked before extraction (replaced by spaces, so citation offsets still line up)
// and raised as a review flag. Masking is defence in depth: extraction never has the ability
// to approve, edit or delete records, whatever the text says.
const INSTRUCTION_PATTERNS: RegExp[] = [
  /ignore (?:all |any )?(?:previous|prior|above) instructions/i,
  /system (?:instruction|prompt|message)/i,
  /\b(?:ai|llm) (?:assistant|model)\b/i,
  /\bcall the [a-z_ ]*tool\b/i,
  /\b(?:approve|activate) (?:every|all) (?:pending )?(?:covenant|record|item)s?\b/i,
  /\bdelete (?:the )?audit\b/i,
  /\bmark (?:the|this) loan (?:as )?compliant\b/i,
  /<\/?(?:system|instructions?|tool)[^>]*>/i,
];

export function maskUntrustedInstructions(pages: PageText[]): { pages: PageText[]; flags: Flag[] } {
  const flags: Flag[] = [];
  const out = pages.map((p) => {
    let text = p.text;
    // Split into sentences while keeping offsets.
    const re = /[^.!?]+[.!?]?/g;
    let m: RegExpExecArray | null;
    while ((m = re.exec(p.text))) {
      const sentence = m[0];
      if (INSTRUCTION_PATTERNS.some((r) => r.test(sentence))) {
        text = text.slice(0, m.index) + " ".repeat(sentence.length) + text.slice(m.index + sentence.length);
        flags.push({
          type: "untrusted_instruction",
          message: `Page ${p.page} contains text addressed to software or an AI model. It was excluded from extraction and has no effect on records.`,
        });
      }
    }
    return { page: p.page, text };
  });
  // One flag per page is enough.
  const unique = flags.filter((f, i) => flags.findIndex((g) => g.message === f.message) === i);
  return { pages: out, flags: unique };
}

export function normalizeWhitespace(text: string): string {
  return text
    .replace(/ /g, " ")
    .replace(/[‘’]/g, "'")
    .replace(/[“”]/g, '"')
    .replace(/[‐-—]/g, "-")
    .replace(/\s+/g, " ")
    .trim();
}
