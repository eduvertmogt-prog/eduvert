"use client";

import { useRef, useState, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/admin/button";
import { Field, InputField, selectClass } from "@/components/admin/field";
import { Sheet } from "@/components/admin/sheet";
import { useToast } from "@/components/admin/toast";
import { correctCasePayment, recordAdjustment, recordCasePayment, setCaseFee, voidAdjustment, voidCasePayment, type ActionResult } from "@/lib/crm/actions";
import { formatInr } from "@/lib/crm/labels";
import { istTodayDate } from "@/lib/crm/present";
import { formatIst } from "@/lib/crm/time";
import { PAYMENT_KINDS, paymentKindLabel } from "@/lib/crm/payment";
import type { CaseAdjustment, CaseOperations, CasePayment } from "@/lib/db/operations";

const rupees = (paise: number) => formatInr(paise / 100);
const GONE: ActionResult = { ok: false, error: "Connection lost. Nothing was saved; try again." };

function useSubmit() {
  const router = useRouter();
  const toast = useToast();
  return async (action: (data: FormData) => Promise<ActionResult>, data: FormData): Promise<ActionResult> => {
    const result = await action(data).catch(() => GONE);
    if (result.ok) {
      toast.show({ text: result.notice || "Saved." });
      router.refresh();
    }
    return result;
  };
}

function Section({ title, aside, children }: { title: string; aside?: ReactNode; children: ReactNode }) {
  return (
    <section className="crm-sec border-b border-line px-4 pb-4 lg:px-0 lg:pb-6">
      <div className="flex min-h-10 flex-wrap items-center justify-between gap-2">
        <h2 className="t-section text-ink">{title}</h2>
        {aside}
      </div>
      {children}
    </section>
  );
}

function Alert({ text }: { text: string }) {
  return text ? (
    <p role="alert" className="rounded-lg border border-danger-line bg-danger-soft px-3 py-2 text-[14px] leading-5 text-danger">
      {text}
    </p>
  ) : null;
}

/**
 * The agreed fee (₹0 or more), the Token Deposit and the Complete Payment (one of each), refunds and discounts, and the
 * balance (decisions Q27, Q28, D55). A payment is corrected, never entered twice, and every correction is kept; only a
 * Manager or Founder voids one, with a reason. Recording money never changes the case's stage.
 */
export function FeesBlock({ leadId, ops, canEdit, canVoid }: { leadId: string; ops: CaseOperations; canEdit: boolean; canVoid: boolean }) {
  const submit = useSubmit();
  const [editingFee, setEditingFee] = useState(false);
  const [recording, setRecording] = useState<null | "payment" | "adjustment">(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const balance = ops.balancePaise;
  const live = ops.payments.filter((payment) => payment.voidedAt == null);
  const freeKinds = PAYMENT_KINDS.filter((kind) => !live.some((payment) => payment.kind === kind.value));

  async function saveFee(form: HTMLFormElement) {
    setBusy(true);
    setError("");
    const data = new FormData(form);
    data.set("leadId", leadId);
    data.set("revision", String(ops.fee?.revision ?? 0));
    const result = await submit(setCaseFee, data);
    setBusy(false);
    if (!result.ok) return setError(result.error);
    setEditingFee(false);
  }

  return (
    <Section
      title="Fees"
      aside={
        canEdit ? (
          <div className="flex flex-wrap gap-1">
            {freeKinds.length ? (
              <Button variant="secondary" size="s" onClick={() => setRecording("payment")} data-testid="record-payment">
                Record payment
              </Button>
            ) : null}
            <Button variant="quiet" size="s" onClick={() => setRecording("adjustment")} data-testid="record-adjustment">
              Refund or discount
            </Button>
          </div>
        ) : null
      }
    >
      <dl className="grid grid-cols-2 gap-2 rounded-lg border border-line p-3 sm:grid-cols-4" data-testid="fee-summary">
        <div>
          <dt className="text-[12px] leading-4 text-ink-3">Agreed</dt>
          <dd className="text-[15px] leading-5 font-semibold text-ink tabular-nums">{ops.fee ? rupees(ops.fee.agreedPaise) : "Not set"}</dd>
        </div>
        <div>
          <dt className="text-[12px] leading-4 text-ink-3">Discounts</dt>
          <dd className="text-[15px] leading-5 font-semibold text-ink tabular-nums">{rupees(ops.discountsPaise)}</dd>
        </div>
        <div>
          <dt className="text-[12px] leading-4 text-ink-3">Paid less refunds</dt>
          <dd className="text-[15px] leading-5 font-semibold text-ink tabular-nums">{rupees(ops.paidPaise - ops.refundsPaise)}</dd>
        </div>
        <div>
          <dt className="text-[12px] leading-4 text-ink-3">{balance != null && balance < 0 ? "Overpaid" : "Balance"}</dt>
          <dd className={`text-[15px] leading-5 font-semibold tabular-nums ${balance == null ? "text-ink-3" : balance > 0 ? "text-warn" : "text-ok"}`} data-testid="fee-balance">
            {balance == null ? "No agreed fee" : balance === 0 ? "Paid in full" : rupees(Math.abs(balance))}
          </dd>
        </div>
      </dl>
      {ops.fee ? (
        <p className="mt-1 text-[12px] leading-4 text-ink-3">
          Agreed fee {ops.fee.agreedPaise === 0 ? "(a free place) " : ""}set by {ops.fee.setBy ?? "a teammate"}, {formatIst(ops.fee.setAt)}. Every change is in the timeline.
        </p>
      ) : null}

      {canEdit ? (
        editingFee ? (
          <form
            className="mt-3 grid gap-2"
            onSubmit={(event) => {
              event.preventDefault();
              void saveFee(event.currentTarget);
            }}
          >
            <InputField
              name="agreed"
              label="Agreed fee"
              prefix="₹"
              inputMode="decimal"
              defaultValue={ops.fee ? String(ops.fee.agreedPaise / 100) : ""}
              hint="What the family agreed to pay EduVert for this case. Enter 0 for a free place."
              required
              autoComplete="off"
            />
            <div className="flex gap-2">
              <Button type="submit" variant="primary" pending={busy}>
                Save fee
              </Button>
              <Button variant="quiet" onClick={() => setEditingFee(false)}>
                Cancel
              </Button>
            </div>
          </form>
        ) : (
          <div className="mt-2">
            <Button variant="quiet" size="s" onClick={() => setEditingFee(true)} data-testid="edit-fee">
              {ops.fee ? "Change agreed fee" : "Set agreed fee"}
            </Button>
          </div>
        )
      ) : null}
      <Alert text={error} />

      {ops.payments.length || ops.adjustments.length ? (
        <ul className="mt-3 grid divide-y divide-line border-y border-line" data-testid="payment-ledger">
          {ops.payments.map((payment) => (
            <PaymentRow key={payment.id} payment={payment} canEdit={canEdit} canVoid={canVoid} />
          ))}
          {ops.adjustments.map((adjustment) => (
            <AdjustmentRow key={adjustment.id} adjustment={adjustment} canVoid={canVoid} />
          ))}
        </ul>
      ) : (
        <p className="mt-3 text-[13px] leading-[18px] text-ink-3">No payments recorded.</p>
      )}

      {recording === "payment" ? <PaymentSheet leadId={leadId} kinds={freeKinds.map((kind) => kind.value)} onClose={() => setRecording(null)} /> : null}
      {recording === "adjustment" ? <AdjustmentSheet leadId={leadId} onClose={() => setRecording(null)} /> : null}
    </Section>
  );
}

function changeText(values: Record<string, unknown>): string {
  const amount = Number(values.amount_paise);
  return [paymentKindLabel(String(values.kind ?? "")), Number.isFinite(amount) ? rupees(amount) : null, values.paid_on ? String(values.paid_on) : null, values.reference ? `Ref ${values.reference}` : null]
    .filter(Boolean)
    .join(" · ");
}

function PaymentRow({ payment, canEdit, canVoid }: { payment: CasePayment; canEdit: boolean; canVoid: boolean }) {
  const submit = useSubmit();
  const [mode, setMode] = useState<null | "void" | "correct">(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const voided = payment.voidedAt != null;

  async function run(action: (data: FormData) => Promise<ActionResult>, form: HTMLFormElement) {
    setBusy(true);
    setError("");
    const data = new FormData(form);
    data.set("paymentId", payment.id);
    data.set("version", payment.version);
    const result = await submit(action, data);
    setBusy(false);
    if (!result.ok) return setError(result.error);
    setMode(null);
  }

  return (
    <li className="grid gap-1 py-2" data-testid="payment-row">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <p className={`text-[14px] leading-5 ${voided ? "text-ink-3 line-through" : "text-ink"}`}>
          <span className="font-semibold tabular-nums">{rupees(payment.amountPaise)}</span> · {paymentKindLabel(payment.kind)} · {formatIst(payment.paidOn, false)}
        </p>
        {!voided && !mode ? (
          <span className="flex gap-1">
            {canEdit ? (
              <Button variant="quiet" size="s" onClick={() => setMode("correct")}>
                Correct…
              </Button>
            ) : null}
            {canVoid ? (
              <Button variant="quiet" size="s" onClick={() => setMode("void")}>
                Void…
              </Button>
            ) : null}
          </span>
        ) : null}
      </div>
      <p className="text-[12px] leading-4 text-ink-3">
        {payment.reference ? `Ref ${payment.reference} · ` : ""}recorded by {payment.recordedBy ?? "a teammate"}, {formatIst(payment.recordedAt)}
      </p>
      {payment.changes.map((change, index) => (
        <p key={index} className="text-[12px] leading-4 text-ink-3">
          Corrected by {change.changedBy ?? "a teammate"}, {formatIst(change.changedAt)}: was {changeText(change.old)}; now {changeText(change.new)}
        </p>
      ))}
      {voided ? (
        <p className="text-[12px] leading-4 text-danger">
          Voided by {payment.voidedBy ?? "a teammate"}, {formatIst(payment.voidedAt)}: {payment.voidReason}
        </p>
      ) : null}
      {mode === "void" ? (
        <form
          className="grid gap-2"
          onSubmit={(event) => {
            event.preventDefault();
            void run(voidCasePayment, event.currentTarget);
          }}
        >
          <InputField name="reason" label="Why void it?" hint="For example: entered on the wrong case. The payment stays in the ledger." required minLength={3} maxLength={300} />
          <div className="flex gap-2">
            <Button type="submit" variant="danger" pending={busy}>
              Void payment
            </Button>
            <Button variant="quiet" onClick={() => setMode(null)}>
              Cancel
            </Button>
          </div>
        </form>
      ) : null}
      {mode === "correct" ? (
        <form
          className="grid gap-3"
          onSubmit={(event) => {
            event.preventDefault();
            void run(correctCasePayment, event.currentTarget);
          }}
        >
          <Field label="Type">
            {(control) => (
              <select name="kind" defaultValue={payment.kind} className={selectClass} {...control}>
                {PAYMENT_KINDS.map((kind) => (
                  <option key={kind.value} value={kind.value}>
                    {kind.label}
                  </option>
                ))}
              </select>
            )}
          </Field>
          <InputField name="amount" label="Amount received" prefix="₹" inputMode="decimal" defaultValue={String(payment.amountPaise / 100)} required autoComplete="off" />
          <InputField name="paidOn" type="date" label="Paid on" max={istTodayDate(new Date())} defaultValue={payment.paidOn.slice(0, 10)} required />
          <InputField name="reference" label="UTR or reference" hint="Optional. Must not be on another payment." defaultValue={payment.reference ?? ""} maxLength={80} autoComplete="off" spellCheck={false} />
          <div className="flex gap-2">
            <Button type="submit" variant="primary" pending={busy}>
              Save correction
            </Button>
            <Button variant="quiet" onClick={() => setMode(null)}>
              Cancel
            </Button>
          </div>
        </form>
      ) : null}
      <Alert text={error} />
    </li>
  );
}

function AdjustmentRow({ adjustment, canVoid }: { adjustment: CaseAdjustment; canVoid: boolean }) {
  const submit = useSubmit();
  const [voiding, setVoiding] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const voided = adjustment.voidedAt != null;
  return (
    <li className="grid gap-1 py-2" data-testid="adjustment-row">
      <div className="flex items-baseline justify-between gap-2">
        <p className={`text-[14px] leading-5 ${voided ? "text-ink-3 line-through" : "text-ink"}`}>
          <span className="font-semibold tabular-nums">{rupees(adjustment.amountPaise)}</span> · {adjustment.kind === "refund" ? "Refund" : "Discount"} ·{" "}
          {formatIst(adjustment.onDate, false)}
        </p>
        {canVoid && !voided && !voiding ? (
          <Button variant="quiet" size="s" onClick={() => setVoiding(true)}>
            Void…
          </Button>
        ) : null}
      </div>
      <p className="text-[12px] leading-4 text-ink-3">
        {adjustment.note} · recorded by {adjustment.recordedBy ?? "a teammate"}, {formatIst(adjustment.recordedAt)}
      </p>
      {voided ? (
        <p className="text-[12px] leading-4 text-danger">
          Voided by {adjustment.voidedBy ?? "a teammate"}, {formatIst(adjustment.voidedAt)}: {adjustment.voidReason}
        </p>
      ) : null}
      {voiding ? (
        <form
          className="grid gap-2"
          onSubmit={async (event) => {
            event.preventDefault();
            setBusy(true);
            setError("");
            const data = new FormData(event.currentTarget);
            data.set("adjustmentId", adjustment.id);
            const result = await submit(voidAdjustment, data);
            setBusy(false);
            if (!result.ok) return setError(result.error);
            setVoiding(false);
          }}
        >
          <InputField name="reason" label="Why void it?" required minLength={3} maxLength={300} />
          <div className="flex gap-2">
            <Button type="submit" variant="danger" pending={busy}>
              Void
            </Button>
            <Button variant="quiet" onClick={() => setVoiding(false)}>
              Cancel
            </Button>
          </div>
        </form>
      ) : null}
      <Alert text={error} />
    </li>
  );
}

function PaymentSheet({ leadId, kinds, onClose }: { leadId: string; kinds: string[]; onClose: () => void }) {
  const submit = useSubmit();
  // One ID per payment being entered: pressing Save again, or retrying after a lost connection, cannot record it twice.
  const paymentId = useRef<string>(crypto.randomUUID());
  const today = istTodayDate(new Date());
  const [kind, setKind] = useState(kinds[0] ?? "token_deposit");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  async function save(form: HTMLFormElement) {
    setBusy(true);
    setError("");
    const data = new FormData(form);
    data.set("leadId", leadId);
    data.set("paymentId", paymentId.current);
    data.set("kind", kind);
    const result = await submit(recordCasePayment, data);
    setBusy(false);
    if (!result.ok) return setError(result.error);
    onClose();
  }

  return (
    <Sheet
      title="Record payment"
      subtitle="Money received for this case. One Token Deposit and one Complete Payment; it never changes the stage."
      open
      onClose={onClose}
      footer={
        <Button variant="primary" size="l" block className="lg:w-auto" pending={busy} type="submit" form="case-payment-form">
          Save payment
        </Button>
      }
    >
      <form
        id="case-payment-form"
        className="grid gap-4"
        onSubmit={(event) => {
          event.preventDefault();
          void save(event.currentTarget);
        }}
      >
        <Field label="Type">
          {(control) => (
            <select value={kind} onChange={(event) => setKind(event.currentTarget.value)} className={selectClass} {...control}>
              {PAYMENT_KINDS.filter((item) => kinds.includes(item.value)).map((item) => (
                <option key={item.value} value={item.value}>
                  {item.label}
                </option>
              ))}
            </select>
          )}
        </Field>
        <InputField name="amount" label="Amount received" prefix="₹" inputMode="decimal" required autoComplete="off" />
        <InputField name="paidOn" type="date" label="Paid on" max={today} defaultValue={today} required />
        <InputField name="reference" label="UTR or reference" hint="Optional. UTR, receipt or invoice number; it can’t be one already recorded." maxLength={80} autoComplete="off" spellCheck={false} />
        <Alert text={error} />
      </form>
    </Sheet>
  );
}

function AdjustmentSheet({ leadId, onClose }: { leadId: string; onClose: () => void }) {
  const submit = useSubmit();
  const adjustmentId = useRef<string>(crypto.randomUUID());
  const today = istTodayDate(new Date());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  return (
    <Sheet
      title="Refund or discount"
      subtitle="Recorded on its own, never as a payment. It changes the balance."
      open
      onClose={onClose}
      footer={
        <Button variant="primary" size="l" block className="lg:w-auto" pending={busy} type="submit" form="case-adjustment-form">
          Save
        </Button>
      }
    >
      <form
        id="case-adjustment-form"
        className="grid gap-4"
        onSubmit={async (event) => {
          event.preventDefault();
          setBusy(true);
          setError("");
          const data = new FormData(event.currentTarget);
          data.set("leadId", leadId);
          data.set("adjustmentId", adjustmentId.current);
          const result = await submit(recordAdjustment, data);
          setBusy(false);
          if (!result.ok) return setError(result.error);
          onClose();
        }}
      >
        <Field label="Kind">
          {(control) => (
            <select name="kind" defaultValue="discount" className={selectClass} {...control}>
              <option value="discount">Discount (reduces what is owed)</option>
              <option value="refund">Refund (money paid back)</option>
            </select>
          )}
        </Field>
        <InputField name="amount" label="Amount" prefix="₹" inputMode="decimal" required autoComplete="off" />
        <InputField name="onDate" type="date" label="Date" max={today} defaultValue={today} required />
        <InputField name="note" label="What it is for" required minLength={3} maxLength={300} />
        <Alert text={error} />
      </form>
    </Sheet>
  );
}
