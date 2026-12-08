# AI processing

## Default: no AI provider

Out of the box, every document is processed by `pattern-v1`, a deterministic extractor that
runs inside the application. No document content leaves the app's own infrastructure (Vercel
Functions, Neon, Vercel Blob). The demo runs this way.

## Optional: model-assisted extraction

`src/services/extraction/llm.ts` can draft financial covenants with a model through the
Vercel AI Gateway. All of the following must be true before it is used:

1. An administrator sets **AI-assisted extraction** to *Vercel AI Gateway* in Administration.
2. The model is on the deployment's approved list (`AI_APPROVED_MODELS`).
3. The administrator ticks the box confirming the institution has reviewed and approved the
   provider.
4. `AI_GATEWAY_API_KEY` is set, or the deployment uses Vercel OIDC.

Safeguards in the code:

- Only pages containing covenant language are sent, up to the configured character cap.
- Document text goes in a delimited data block. The system prompt says to treat it as
  untrusted. The model gets no tools.
- Output must match a strict zod schema. Every value has to quote the exact text it came
  from, and that quote has to appear on the cited page, or the value is dropped and flagged.
- Results are drafts. Activation always needs an analyst submission and an independent
  approver.

## What the institution must document before enabling it

This repository can't answer these for you. They depend on contracts and configuration:

| Topic | Where to find it |
| --- | --- |
| Prompt and output retention by the gateway and the model provider | Vercel AI Gateway terms; the model provider's API data-usage policy; any zero-data-retention agreement |
| Use of data for model training | Provider API terms (commercial API terms usually exclude training; confirm in your contract) |
| Data residency and processing region | Gateway routing settings and provider region options |
| Subprocessors | Vercel and model-provider subprocessor lists |
| Incident notification | Your DPA with each provider |

Record the decision, the reviewer and the date in your vendor-management system before
ticking the approval box.
