import { createHash } from "node:crypto";

export const MAX_UPLOAD_BYTES = Number(process.env.MAX_UPLOAD_BYTES ?? (process.env.VERCEL ? 4 * 1024 * 1024 : 20 * 1024 * 1024));

export type ScanResult = {
  verdict: "clean" | "rejected";
  engine: string;
  checks: string[];
  reasons: string[];
  scannedAt: string;
};

export function sha256(buf: Buffer): string {
  return createHash("sha256").update(buf).digest("hex");
}

export function detectType(buf: Buffer, filename: string): "application/pdf" | "text/csv" | null {
  if (buf.subarray(0, 5).toString("latin1") === "%PDF-") return "application/pdf";
  if (/\.csv$/i.test(filename) && !buf.includes(0) && isUtf8(buf)) return "text/csv";
  return null;
}

function isUtf8(buf: Buffer) {
  try {
    new TextDecoder("utf-8", { fatal: true }).decode(buf);
    return true;
  } catch {
    return false;
  }
}

// EICAR anti-malware test string, split so this source file is not itself flagged.
const EICAR = "X5O!P%@AP[4\\PZX54(P^)7CC)7}$" + "EICAR-STANDARD-ANTIVIRUS-TEST-FILE!$H+H*";

/**
 * Upload screening. Built-in structural checks always run. If SCANNER_URL is configured the
 * file is also sent to that malware-scanning service (expects JSON {"clean": boolean}).
 * Without SCANNER_URL there is no signature-based malware engine; see docs/CONTROLS.md.
 */
export async function scanUpload(buf: Buffer, mimeType: string): Promise<ScanResult> {
  const checks: string[] = [];
  const reasons: string[] = [];
  checks.push("size-limit");
  if (buf.length > MAX_UPLOAD_BYTES) reasons.push(`File exceeds ${MAX_UPLOAD_BYTES} bytes`);
  if (buf.length === 0) reasons.push("File is empty");
  checks.push("eicar-signature");
  if (buf.includes(Buffer.from(EICAR, "latin1"))) reasons.push("Matches the EICAR malware test signature");

  if (mimeType === "application/pdf") {
    checks.push("pdf-structure");
    const raw = buf.toString("latin1");
    if (!/%%EOF\s*$/.test(raw.slice(-1024))) reasons.push("PDF is truncated (no end-of-file marker)");
    if (/\/(JavaScript|JS)\b/.test(raw)) reasons.push("PDF contains embedded JavaScript");
    if (/\/Launch\b/.test(raw)) reasons.push("PDF contains a launch action");
    if (/\/EmbeddedFile\b/.test(raw)) reasons.push("PDF contains embedded files");
    if (/\/Encrypt\b/.test(raw)) reasons.push("PDF is encrypted and cannot be screened");
  }

  let engine = "structural-checks";
  if (process.env.SCANNER_URL && reasons.length === 0) {
    engine = "structural-checks+external";
    checks.push("external-scanner");
    const res = await fetch(process.env.SCANNER_URL, {
      method: "POST",
      headers: { "content-type": "application/octet-stream", ...(process.env.SCANNER_TOKEN ? { authorization: `Bearer ${process.env.SCANNER_TOKEN}` } : {}) },
      body: new Uint8Array(buf),
    });
    if (!res.ok) reasons.push(`Scanner unavailable (${res.status}); file stays quarantined`);
    else {
      const body = (await res.json()) as { clean?: boolean };
      if (body.clean !== true) reasons.push("External scanner reported a threat");
    }
  }
  return { verdict: reasons.length ? "rejected" : "clean", engine, checks, reasons, scannedAt: new Date().toISOString() };
}
