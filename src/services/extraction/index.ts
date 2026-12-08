import type { InstitutionSettings } from "@/db/schema";
import { GatewayLlmExtractor } from "./llm";
import { PatternExtractor } from "./pattern";
import type { Extractor } from "./types";

/** Picks the extractor allowed by the institution's AI processing settings. */
export function extractorFor(settings: InstitutionSettings, kind: string): Extractor {
  const llmAllowed =
    settings.aiProvider === "gateway" && settings.aiApproved === true && Boolean(settings.aiModel) &&
    kind === "agreement" && Boolean(process.env.AI_GATEWAY_API_KEY || process.env.VERCEL_OIDC_TOKEN);
  if (llmAllowed) return new GatewayLlmExtractor(settings.aiModel!, settings.aiMaxCharsPerCall ?? 24_000);
  return new PatternExtractor();
}

export { PatternExtractor };
