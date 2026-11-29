"use client";

import { useRef, useState, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/admin/button";
import { Field, InputField, selectClass } from "@/components/admin/field";
import { Sheet } from "@/components/admin/sheet";
import { useToast } from "@/components/admin/toast";
import { placeInBatch, recordCasePayment, setCaseFee, voidCasePayment, type ActionResult } from "@/lib/crm/actions";
import { formatInr } from "@/lib/crm/labels";
import { istTodayDate } from "@/lib/crm/present";
import { programmeFor } from "@/lib/crm/programmes";
import { formatIst } from "@/lib/crm/time";
import type { CaseOperations, CasePayment } from "@/lib/db/operations";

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
      <div className="flex min-h-10 items-center justify-between gap-2">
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
 * The agreed fee, every payment received (deposits and instalments) and the balance. Payments are never edited or
 * deleted; a mistake is voided with a reason and stays visible. Recording money does not change the case's stage.
 */
export function FeesBlock({ leadId, ops, canEdit }: { leadId: string; ops: CaseOperations; canEdit: boolean }) {
  const submit = useSubmit();
  const [editingFee, setEditingFee] = useState(false);
  const [recording, setRecording] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const balance = ops.balancePaise;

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
          <Button variant="secondary" size="s" onClick={() => setRecording(true)} data-testid="record-payment">
            Record payment
          </Button>
        ) : null
      }
    >
      <dl className="grid grid-cols-3 gap-2 rounded-lg border border-line p-3" data-testid="fee-summary">
        <div>
          <dt className="text-[12px] leading-4 text-ink-3">Agreed</dt>
          <dd className="text-[15px] leading-5 font-semibold text-ink tabular-nums">{ops.fee ? rupees(ops.fee.agreedPaise) : "Not set"}</dd>
        </div>
        <div>
          <dt className="text-[12px] leading-4 text-ink-3">Received</dt>
          <dd className="text-[15px] leading-5 font-semibold text-ink tabular-nums">{rupees(ops.receivedPaise)}</dd>
        </div>
        <div>
          <dt className="text-[12px] leading-4 text-ink-3">{balance != null && balance < 0 ? "Overpaid" : "Balance"}</dt>
          <dd className={`text-[15px] leading-5 font-semibold tabular-nums ${balance == null ? "text-ink-3" : balance > 0 ? "text-warn" : "text-ok"}`} data-testid="fee-balance">
            {balance == null ? "—" : balance === 0 ? "Paid in full" : rupees(Math.abs(balance))}
          </dd>
        </div>
      </dl>
      {ops.fee ? (
        <p className="mt-1 text-[12px] leading-4 text-ink-3">
          Agreed fee set by {ops.fee.setBy ?? "a teammate"}, {formatIst(ops.fee.setAt)}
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
            <InputField name="agreed" label="Agreed fee" prefix="₹" inputMode="decimal" defaultValue={ops.fee ? String(ops.fee.agreedPaise / 100) : ""} hint="What the family agreed to pay EduVert for this case." required autoComplete="off" />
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

      {ops.payments.length ? (
        <ul className="mt-3 grid divide-y divide-line border-y border-line" data-testid="payment-ledger">
          {ops.payments.map((payment) => (
            <PaymentRow key={payment.id} payment={payment} canEdit={canEdit} />
          ))}
        </ul>
      ) : (
        <p className="mt-3 text-[13px] leading-[18px] text-ink-3">No payments recorded.</p>
      )}

      {recording ? <PaymentSheet leadId={leadId} onClose={() => setRecording(false)} /> : null}
    </Section>
  );
}

function PaymentRow({ payment, canEdit }: { payment: CasePayment; canEdit: boolean }) {
  const submit = useSubmit();
  const [voiding, setVoiding] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const voided = payment.voidedAt != null;

  async function voidIt(form: HTMLFormElement) {
    setBusy(true);
    setError("");
    const data = new FormData(form);
    data.set("paymentId", payment.id);
    const result = await submit(voidCasePayment, data);
    setBusy(false);
    if (!result.ok) return setError(result.error);
    setVoiding(false);
  }

  return (
    <li className="grid gap-1 py-2" data-testid="payment-row">
      <div className="flex items-baseline justify-between gap-2">
        <p className={`text-[14px] leading-5 ${voided ? "text-ink-3 line-through" : "text-ink"}`}>
          <span className="font-semibold tabular-nums">{rupees(payment.amountPaise)}</span> · {payment.kind === "deposit" ? "Deposit" : "Instalment"} · {formatIst(payment.paidOn, false)}
        </p>
        {canEdit && !voided && !voiding ? (
          <Button variant="quiet" size="s" onClick={() => setVoiding(true)}>
            Void…
          </Button>
        ) : null}
      </div>
      <p className="text-[12px] leading-4 text-ink-3">
        {payment.reference ? `Ref ${payment.reference} · ` : ""}recorded by {payment.recordedBy ?? "a teammate"}, {formatIst(payment.recordedAt)}
      </p>
      {voided ? (
        <p className="text-[12px] leading-4 text-danger">
          Voided by {payment.voidedBy ?? "a teammate"}, {formatIst(payment.voidedAt)}: {payment.voidReason}
        </p>
      ) : null}
      {voiding ? (
        <form
          className="grid gap-2"
          onSubmit={(event) => {
            event.preventDefault();
            void voidIt(event.currentTarget);
          }}
        >
          <InputField name="reason" label="Why void it?" hint="For example: entered twice, wrong amount. The payment stays in the ledger." required minLength={3} maxLength={300} />
          <div className="flex gap-2">
            <Button type="submit" variant="danger" pending={busy}>
              Void payment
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

function PaymentSheet({ leadId, onClose }: { leadId: string; onClose: () => void }) {
  const submit = useSubmit();
  // One ID per payment being entered: pressing Save again cannot record it twice.
  const paymentId = useRef<string>(crypto.randomUUID());
  const today = istTodayDate(new Date());
  const [kind, setKind] = useState("deposit");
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
      subtitle="Money received for this case. It does not change the stage."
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
              <option value="deposit">Deposit</option>
              <option value="instalment">Instalment</option>
            </select>
          )}
        </Field>
        <InputField name="amount" label="Amount received" prefix="₹" inputMode="decimal" required autoComplete="off" />
        <InputField name="paidOn" type="date" label="Paid on" max={today} defaultValue={today} required />
        <InputField name="reference" label="Reference" hint="Optional. UTR, receipt or invoice number." maxLength={80} autoComplete="off" spellCheck={false} />
        <Alert text={error} />
      </form>
    </Sheet>
  );
}

/**
 * The case's place in its team's batches: seated, waitlisted, or not placed. Seats are limited by capacity (checked in
 * the database); a full batch offers the waitlist, and a waitlisted student is promoted when a seat frees.
 */
export function BatchBlock({ leadId, team, ops, canEdit }: { leadId: string; team: string; ops: CaseOperations; canEdit: boolean }) {
  const submit = useSubmit();
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [choice, setChoice] = useState("");
  const placed = ops.batches.filter((batch) => batch.state);
  const open = ops.batches.filter((batch) => !batch.state && batch.accepting);
  const chosen = open.find((batch) => batch.id === choice);

  async function act(batchId: string, action: string) {
    setBusy(`${batchId}:${action}`);
    setError("");
    const data = new FormData();
    data.set("batchId", batchId);
    data.set("leadId", leadId);
    data.set("action", action);
    const result = await submit(placeInBatch, data);
    setBusy("");
    if (!result.ok) setError(result.error);
    else setChoice("");
  }

  if (!ops.batches.length && !ops.liveClasses.length) return null;
  return (
    <Section title={ops.batches.length ? "Batch" : "Live classes"}>
      {placed.length ? (
        <ul className="grid gap-2" data-testid="batch-placements">
          {placed.map((batch) => (
            <li key={batch.id} className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-line p-3">
              <div>
                <p className="text-[14px] leading-5 font-semibold text-ink">{batch.name}</p>
                <p className="text-[12px] leading-4 text-ink-3">
                  {programmeFor(team, batch.program)?.label ?? batch.program} · starts {formatIst(batch.startsOn, false)} · {batch.seated}/{batch.capacity} seats
                </p>
                <p className={`mt-0.5 text-[13px] leading-[18px] font-medium ${batch.state === "seated" ? "text-ok" : "text-warn"}`}>{batch.state === "seated" ? "Seat taken" : "On the waitlist"}</p>
              </div>
              {canEdit ? (
                <div className="flex gap-2">
                  {batch.state === "waitlisted" ? (
                    <Button variant="secondary" size="s" disabled={batch.seated >= batch.capacity} pending={busy === `${batch.id}:promote`} onClick={() => void act(batch.id, "promote")}>
                      {batch.seated >= batch.capacity ? "No seat free" : "Give a seat"}
                    </Button>
                  ) : null}
                  <Button variant="quiet" size="s" pending={busy === `${batch.id}:remove`} onClick={() => void act(batch.id, "remove")}>
                    Remove
                  </Button>
                </div>
              ) : null}
            </li>
          ))}
        </ul>
      ) : ops.batches.length ? (
        <p className="text-[13px] leading-[18px] text-ink-3">Not in a batch.</p>
      ) : null}

      {canEdit && open.length ? (
        <div className="mt-3 grid gap-2 sm:grid-cols-[minmax(0,1fr)_auto] sm:items-end">
          <Field label="Add to a batch">
            {(control) => (
              <select value={choice} onChange={(event) => setChoice(event.currentTarget.value)} className={selectClass} {...control} data-testid="batch-choice">
                <option value="">Choose a batch</option>
                {open.map((batch) => (
                  <option key={batch.id} value={batch.id}>
                    {batch.name} · {formatIst(batch.startsOn, false)} · {batch.seated >= batch.capacity ? `full, ${batch.waitlisted} waiting` : `${batch.capacity - batch.seated} seats left`}
                  </option>
                ))}
              </select>
            )}
          </Field>
          {chosen ? (
            chosen.seated >= chosen.capacity ? (
              <Button variant="secondary" pending={busy === `${chosen.id}:waitlist`} onClick={() => void act(chosen.id, "waitlist")}>
                Add to waitlist
              </Button>
            ) : (
              <Button variant="secondary" pending={busy === `${chosen.id}:seat`} onClick={() => void act(chosen.id, "seat")}>
                Take a seat
              </Button>
            )
          ) : null}
        </div>
      ) : null}
      <div className="mt-2">
        <Alert text={error} />
      </div>

      {ops.liveClasses.length ? (
        <div className="mt-3">
          <h3 className="text-[13px] leading-[18px] font-semibold text-ink">Live classes booked from the website</h3>
          <ul className="mt-1 grid gap-1">
            {ops.liveClasses.map((booking) => (
              <li key={booking.sessionId} className="text-[13px] leading-[18px] text-ink-2">
                {formatIst(booking.startsAt)} · {booking.mode === "online" ? "Online" : "Classroom"} ·{" "}
                <span className={booking.state === "booked" && !booking.cancelled ? "text-ok" : "text-danger"}>
                  {booking.cancelled ? "session cancelled: call them" : booking.state === "booked" ? "booked" : booking.state === "over_capacity" ? "booked after it was full: call them" : "session had closed: call them"}
                </span>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
    </Section>
  );
}
