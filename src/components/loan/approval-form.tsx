import { decideAction } from "@/app/actions";

export function ApprovalForm({ approvalId, back, breach }: { approvalId: string; back: string; breach?: boolean }) {
  return (
    <form action={decideAction} className="stack-8">
      <input type="hidden" name="approvalId" value={approvalId} />
      <input type="hidden" name="back" value={back} />
      {breach ? (
        <div className="field">
          <label htmlFor={`nd-${approvalId}`}>Notice date sent to borrower (sets the cure deadline)</label>
          <input id={`nd-${approvalId}`} className="input" type="date" name="noticeDate" />
        </div>
      ) : null}
      <div className="field">
        <label htmlFor={`note-${approvalId}`}>Decision note</label>
        <textarea id={`note-${approvalId}`} className="input" name="note" rows={2} placeholder="Required when rejecting" />
      </div>
      <div className="row">
        <button className="btn primary" name="decision" value="approved" type="submit">{breach ? "Confirm breach" : "Approve"}</button>
        <button className="btn danger" name="decision" value="rejected" type="submit">{breach ? "Not a breach" : "Reject"}</button>
      </div>
    </form>
  );
}
