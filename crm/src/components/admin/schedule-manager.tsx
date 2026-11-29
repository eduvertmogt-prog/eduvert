"use client";

import { useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Plus } from "lucide-react";
import { Button } from "@/components/admin/button";
import { Field, InputField, selectClass } from "@/components/admin/field";
import { useToast } from "@/components/admin/toast";
import { cancelLiveClass, saveBatch, saveLiveClass, type ActionResult } from "@/lib/crm/actions";
import { PROGRAMMES, programmeFor } from "@/lib/crm/programmes";
import { formatIst } from "@/lib/crm/time";
import type { BatchRow, LiveClassRow } from "@/lib/db/operations";

const GONE: ActionResult = { ok: false, error: "Connection lost. Nothing was saved; try again." };

function useSubmit() {
  const router = useRouter();
  const toast = useToast();
  return async (action: (data: FormData) => Promise<ActionResult>, data: FormData) => {
    const result = await action(data).catch(() => GONE);
    if (result.ok) {
      toast.show({ text: result.notice || "Saved." });
      router.refresh();
    }
    return result;
  };
}

function Alert({ text }: { text: string }) {
  return text ? (
    <p role="alert" className="rounded-lg border border-danger-line bg-danger-soft px-3 py-2 text-[14px] leading-5 text-danger">
      {text}
    </p>
  ) : null;
}

export function BatchManager({ team, batches }: { team: string; batches: BatchRow[] }) {
  const [adding, setAdding] = useState(false);
  return (
    <div className="grid gap-3 px-4 pb-6 lg:px-0">
      {batches.length === 0 ? <p className="text-[14px] leading-5 text-ink-2">No batches yet. The website shows no batch dates and no seat counts until one is added.</p> : null}
      <ul className="grid gap-3">
        {batches.map((batch) => (
          <BatchItem key={batch.id} team={team} batch={batch} />
        ))}
      </ul>
      {adding ? (
        <BatchForm team={team} onDone={() => setAdding(false)} />
      ) : (
        <div>
          <Button variant="secondary" onClick={() => setAdding(true)} data-testid="add-batch">
            <Plus aria-hidden="true" className="h-4 w-4" />
            Add batch
          </Button>
        </div>
      )}
    </div>
  );
}

function BatchItem({ team, batch }: { team: string; batch: BatchRow }) {
  const [editing, setEditing] = useState(false);
  const seated = batch.seats.filter((seat) => seat.state === "seated");
  const waiting = batch.seats.filter((seat) => seat.state === "waitlisted");
  const past = batch.startsOn < new Date().toISOString().slice(0, 10);
  return (
    <li className="rounded-lg border border-line p-3" data-testid="batch-item">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <div>
          <p className="text-[15px] leading-5 font-semibold text-ink">{batch.name}</p>
          <p className="text-[13px] leading-[18px] text-ink-2">
            {programmeFor(team, batch.program)?.label ?? batch.program} · {formatIst(batch.startsOn, false)}
            {batch.endsOn ? ` to ${formatIst(batch.endsOn, false)}` : ""}
            {batch.mode ? ` · ${batch.mode}` : ""}
          </p>
          <p className="text-[13px] leading-[18px] text-ink-2">
            <strong className="font-semibold text-ink tabular-nums">
              {seated.length}/{batch.capacity}
            </strong>{" "}
            seats taken{waiting.length ? ` · ${waiting.length} waiting` : ""}
            {batch.applicationsCloseOn ? ` · applications close ${formatIst(batch.applicationsCloseOn, false)}` : ""}
          </p>
          <p className={`text-[12px] leading-4 font-medium ${batch.accepting && !past ? "text-ok" : "text-ink-3"}`}>
            {past ? "Started: not on the website" : batch.accepting ? "On the website" : "Not accepting: hidden from the website"}
          </p>
        </div>
        {!editing ? (
          <Button variant="quiet" size="s" onClick={() => setEditing(true)}>
            Edit
          </Button>
        ) : null}
      </div>
      {editing ? <BatchForm team={team} batch={batch} onDone={() => setEditing(false)} /> : null}
      {batch.seats.length ? (
        <details className="mt-2">
          <summary className="cursor-pointer text-[13px] leading-[18px] font-medium text-ink-2">Students ({batch.seats.length})</summary>
          <ul className="mt-1 grid gap-0.5 text-[13px] leading-[18px]">
            {batch.seats.map((seat) => (
              <li key={seat.leadId}>
                <Link href={`/admin/leads/${seat.leadId}`} className="text-ink underline-offset-2 hover:underline">
                  {seat.name}
                </Link>{" "}
                <span className={seat.state === "seated" ? "text-ink-3" : "text-warn"}>· {seat.state === "seated" ? "seated" : "waitlist"}</span>
              </li>
            ))}
          </ul>
        </details>
      ) : null}
    </li>
  );
}

function BatchForm({ team, batch, onDone }: { team: string; batch?: BatchRow; onDone: () => void }) {
  const submit = useSubmit();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function save(form: HTMLFormElement) {
    setBusy(true);
    setError("");
    const data = new FormData(form);
    data.set("team", team);
    if (batch) {
      data.set("batchId", batch.id);
      data.set("revision", String(batch.revision));
    }
    data.set("accepting", (form.elements.namedItem("acceptingBox") as HTMLInputElement | null)?.checked ? "true" : "false");
    const result = await submit(saveBatch, data);
    setBusy(false);
    if (!result.ok) return setError(result.error);
    onDone();
  }
  return (
    <form
      className="mt-3 grid gap-3 rounded-lg border border-line-strong p-3"
      onSubmit={(event) => {
        event.preventDefault();
        void save(event.currentTarget);
      }}
    >
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Course">
          {(control) => (
            <select name="program" defaultValue={batch?.program ?? ""} required className={selectClass} {...control}>
              <option value="">Choose a course</option>
              {(PROGRAMMES[team as "dm" | "sa"] ?? []).map((item) => (
                <option key={item.slug} value={item.slug}>
                  {item.label}
                </option>
              ))}
            </select>
          )}
        </Field>
        <InputField name="name" label="Batch name" defaultValue={batch?.name} placeholder="Weekend, Jan 2027" required maxLength={80} />
      </div>
      <div className="grid gap-3 sm:grid-cols-3">
        <InputField name="startsOn" type="date" label="Starts" defaultValue={batch?.startsOn} required />
        <InputField name="endsOn" type="date" label="Ends" defaultValue={batch?.endsOn ?? ""} hint="Optional" />
        <InputField name="closesOn" type="date" label="Applications close" defaultValue={batch?.applicationsCloseOn ?? ""} hint="Optional. Defaults to the start." />
      </div>
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Mode">
          {(control) => (
            <select name="mode" defaultValue={batch?.mode ?? ""} className={selectClass} {...control}>
              <option value="">Not set</option>
              <option value="classroom">Classroom</option>
              <option value="online">Online</option>
              <option value="hybrid">Hybrid</option>
            </select>
          )}
        </Field>
        <InputField name="capacity" label="Seats" inputMode="numeric" defaultValue={batch ? String(batch.capacity) : ""} required hint="The website counts down from this as students are seated." />
      </div>
      <label className="flex min-h-11 items-center gap-3 text-[14px] leading-5 text-ink">
        <input type="checkbox" name="acceptingBox" defaultChecked={batch?.accepting ?? true} className="h-5 w-5 accent-brand" />
        Accepting applications (shown on the website)
      </label>
      <Alert text={error} />
      <div className="flex gap-2">
        <Button type="submit" variant="primary" pending={busy}>
          {batch ? "Save batch" : "Add batch"}
        </Button>
        <Button variant="quiet" onClick={onDone}>
          Cancel
        </Button>
      </div>
    </form>
  );
}

export function LiveClassManager({ team, sessions }: { team: string; sessions: LiveClassRow[] }) {
  const submit = useSubmit();
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");

  async function add(form: HTMLFormElement) {
    setBusy("add");
    setError("");
    const data = new FormData(form);
    data.set("team", team);
    const result = await submit(saveLiveClass, data);
    setBusy("");
    if (!result.ok) return setError(result.error);
    form.reset();
  }
  async function cancel(id: string) {
    setBusy(id);
    setError("");
    const data = new FormData();
    data.set("sessionId", id);
    const result = await submit(cancelLiveClass, data);
    setBusy("");
    if (!result.ok) setError(result.error);
  }

  return (
    <div className="grid gap-3 px-4 pb-6 lg:px-0">
      {sessions.length === 0 ? <p className="text-[14px] leading-5 text-ink-2">No live classes scheduled. The website offers none until one is added.</p> : null}
      <ul className="grid divide-y divide-line border-y border-line">
        {sessions.map((session) => {
          const booked = session.bookings.filter((booking) => booking.state === "booked").length;
          const flagged = session.bookings.length - booked;
          const past = new Date(session.startsAt).getTime() < new Date().getTime();
          return (
            <li key={session.id} className="flex flex-wrap items-center justify-between gap-2 py-2" data-testid="live-class">
              <div>
                <p className={`text-[14px] leading-5 font-medium ${session.cancelled ? "text-ink-3 line-through" : "text-ink"}`}>
                  {formatIst(session.startsAt)} · {session.mode === "online" ? "Online" : "Classroom"}
                </p>
                <p className="text-[12px] leading-4 text-ink-3">
                  {booked} booked{session.capacity ? ` of ${session.capacity}` : " (no limit)"}
                  {flagged ? ` · ${flagged} to call back` : ""}
                  {session.cancelled ? " · cancelled" : past ? " · finished" : ""}
                </p>
              </div>
              {!session.cancelled && !past ? (
                <Button variant="destructive" size="s" pending={busy === session.id} onClick={() => void cancel(session.id)}>
                  Cancel session
                </Button>
              ) : null}
            </li>
          );
        })}
      </ul>
      <form
        className="grid gap-3 sm:grid-cols-[minmax(0,1fr)_minmax(0,9rem)_minmax(0,7rem)_auto] sm:items-end"
        onSubmit={(event) => {
          event.preventDefault();
          void add(event.currentTarget);
        }}
      >
        <InputField name="startsAt" type="datetime-local" label="Date and time (IST)" required />
        <Field label="Mode">
          {(control) => (
            <select name="mode" defaultValue="online" className={selectClass} {...control}>
              <option value="online">Online</option>
              <option value="classroom">Classroom</option>
            </select>
          )}
        </Field>
        <InputField name="capacity" label="Seats" inputMode="numeric" placeholder="No limit" />
        <Button type="submit" variant="secondary" pending={busy === "add"}>
          Add session
        </Button>
      </form>
      <Alert text={error} />
    </div>
  );
}
