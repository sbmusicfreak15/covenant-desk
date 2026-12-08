import { CheckCheck, CircleCheck, CircleHelp, Clock, Minus, OctagonX, ShieldCheck, TriangleAlert } from "lucide-react";
import { STATUS_LABELS } from "@/services/testing";

const ICONS = {
  compliant: CircleCheck,
  approaching: TriangleAlert,
  potential_breach: OctagonX,
  insufficient_evidence: CircleHelp,
  waived: ShieldCheck,
  resolved: CheckCheck,
  reporting_overdue: Clock,
  not_tested: Minus,
} as const;

export function Status({ value }: { value: string }) {
  const key = (value in ICONS ? value : "not_tested") as keyof typeof ICONS;
  const Icon = ICONS[key];
  return (
    <span className={`status ${key}`}>
      <Icon aria-hidden="true" />
      {STATUS_LABELS[key]}
    </span>
  );
}

const DOC_STATUS: Record<string, [string, string]> = {
  quarantined: ["Quarantined, screening", "amber"],
  rejected: ["Rejected by screening", "red"],
  clean: ["Cleared", ""],
  processing: ["Processing", "amber"],
  processed: ["Processed", "accent"],
  failed: ["Failed", "red"],
};

export function DocStatus({ value }: { value: string }) {
  const [label, tone] = DOC_STATUS[value] ?? [value, ""];
  return <span className={`pill ${tone}`}>{label}</span>;
}

const COV_STATUS: Record<string, [string, string]> = {
  draft: ["Draft", "amber"],
  pending_approval: ["Awaiting approval", "amber"],
  active: ["Active", "accent"],
  superseded: ["Superseded", ""],
  rejected: ["Rejected", "red"],
  expired: ["Expired", ""],
};

export function RecordStatus({ value }: { value: string }) {
  const [label, tone] = COV_STATUS[value] ?? [value, ""];
  return <span className={`pill ${tone}`}>{label}</span>;
}
