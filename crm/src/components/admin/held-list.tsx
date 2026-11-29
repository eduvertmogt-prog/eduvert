"use client";

import { useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Button } from "@/components/admin/button";
import { Field, InputField, selectClass } from "@/components/admin/field";
import { useToast } from "@/components/admin/toast";
import { discardHeldEnquiry, fileHeldEnquiry } from "@/lib/crm/actions";
import { PROGRAMMES } from "@/lib/crm/programmes";
import { formatIst } from "@/lib/crm/time";
import type { HeldEnquiry } from "@/lib/db/held";

const str = (value: unknown) => (typeof value === "string" ? value : "");
const rec = (value: unknown) => (value && typeof value === "object" ? (value as Record<string, unknown>) : {});

/**
 * Each held enquiry exactly as the website sent it, why it could not be filed, and its history. Open ones can be
 * corrected and filed (under the original submission ID) or discarded with a reason. Nothing is ever deleted.
 */
export function HeldList({ items, team }: { items: HeldEnquiry[]; team: string }) {
  return (
    <ul className="divide-y divide-line border-y border-line">
      {items.map((item) => (
        <HeldItem key={item.id} item={item} team={team} />
      ))}
    </ul>
  );
}

function HeldItem({ item, team }: { item: HeldEnquiry; team: string }) {
  const router = useRouter();
  const toast = useToast();
  const raw = item.raw;
  const contact = rec(raw.contact);
  const program = rec(raw.program);
  const attribution = rec(raw.attribution);
  const [busy, setBusy] = useState<"" | "file" | "discard">("");
  const [error, setError] = useState("");
  const [discarding, setDiscarding] = useState(false);
  const knownProgram = PROGRAMMES[team as "dm" | "sa"]?.some((p) => p.slug === str(program.slug)) ? str(program.slug) : "";

  async function file(form: HTMLFormElement) {
    setBusy("file");
    setError("");
    const data = new FormData(form);
    data.set("heldId", item.id);
    data.set("team", team);
    data.set("original", JSON.stringify(raw));
    const result = await fileHeldEnquiry(data).catch(() => ({ ok: false, error: "Connection lost. Nothing was filed; try again.", created: [] }));
    setBusy("");
    if (!result.ok) return setError(result.error);
    toast.show({ text: `Filed as ${result.created?.[0]?.reference ?? "a case"}.`, tone: "ok" });
    router.refresh();
  }

  async function discard(form: HTMLFormElement) {
    setBusy("discard");
    setError("");
    const data = new FormData(form);
    data.set("heldId", item.id);
    const result = await discardHeldEnquiry(data).catch(() => ({ ok: false, error: "Connection lost. Nothing changed; try again.", notice: "" }));
    setBusy("");
    if (!result.ok) return setError(result.error);
    toast.show({ text: result.notice || "Discarded.", tone: "ok" });
    router.refresh();
  }

  return (
    <li className="grid gap-3 px-4 py-4 lg:px-0" data-testid="held-item">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <p className="text-[15px] leading-5 font-semibold text-ink">{str(contact.name) || "No name"}</p>
        <p className="text-[12px] leading-4 text-ink-3 tabular-nums">
          {str(raw.formId)} · received {formatIst(item.receivedAt)}
        </p>
      </div>
      <ul className="grid gap-1">
        {item.problems.map((problem) => (
          <li key={problem.field} className="rounded-md bg-danger-soft px-2.5 py-1.5 text-[13px] leading-[18px] text-danger">
            {problem.message}
          </li>
        ))}
      </ul>
      <dl className="grid grid-cols-[110px_minmax(0,1fr)] gap-x-3 gap-y-1 text-[13px] leading-[18px]">
        <dt className="text-ink-3">As submitted</dt>
        <dd className="break-words text-ink">{[str(contact.phone) || "no phone", str(contact.email) || "no email"].join(" · ")}</dd>
        {str(program.label) || str(program.slug) ? (
          <>
            <dt className="text-ink-3">About</dt>
            <dd className="text-ink">{[str(program.label) || str(program.slug), str(raw.intake)].filter(Boolean).join(" · ")}</dd>
          </>
        ) : null}
        {str(raw.message) ? (
          <>
            <dt className="text-ink-3">Message</dt>
            <dd className="break-words whitespace-pre-line text-ink">{str(raw.message)}</dd>
          </>
        ) : null}
        <dt className="text-ink-3">From</dt>
        <dd className="break-words text-ink-2">{[str(attribution.page_url), str(attribution.utm_source), str(attribution.utm_campaign)].filter(Boolean).join(" · ") || "—"}</dd>
        <dt className="text-ink-3">Submission</dt>
        <dd className="font-mono text-[12px] text-ink-3">{item.submissionId}</dd>
      </dl>

      {item.status === "open" ? (
        discarding ? (
          <form
            className="grid gap-2"
            onSubmit={(event) => {
              event.preventDefault();
              void discard(event.currentTarget);
            }}
          >
            <InputField name="reason" label="Why discard it?" hint="For example: spam, a test, a duplicate of another enquiry. The original is kept." required />
            <div className="flex gap-2">
              <Button type="submit" variant="danger" pending={busy === "discard"}>
                Discard
              </Button>
              <Button variant="quiet" onClick={() => setDiscarding(false)}>
                Cancel
              </Button>
            </div>
          </form>
        ) : (
          <form
            className="grid gap-3 rounded-lg border border-line p-3"
            onSubmit={(event) => {
              event.preventDefault();
              void file(event.currentTarget);
            }}
          >
            <p className="text-[13px] leading-[18px] font-semibold text-ink">Correct and file</p>
            <InputField name="name" label="Name" defaultValue={str(contact.name)} required />
            <div className="grid gap-3 sm:grid-cols-2">
              <InputField name="phone" label="Mobile" defaultValue={str(contact.phone)} inputMode="tel" hint="Outside India, start with +" />
              <InputField name="email" label="Email" type="email" defaultValue={str(contact.email)} />
            </div>
            <div className="grid gap-3 sm:grid-cols-2">
              <Field label={team === "sa" ? "Destination" : "Course"}>
                {(control) => (
                  <select name="program" defaultValue={knownProgram} className={selectClass} {...control}>
                    <option value="">Not sure yet</option>
                    {(PROGRAMMES[team as "dm" | "sa"] ?? []).map((p) => (
                      <option key={p.slug} value={p.slug}>
                        {p.label}
                      </option>
                    ))}
                  </select>
                )}
              </Field>
              <InputField name="intake" label="Intake" defaultValue={str(raw.intake)} maxLength={40} />
            </div>
            <div className="flex flex-wrap gap-2">
              <Button type="submit" variant="primary" pending={busy === "file"}>
                File enquiry
              </Button>
              <Button variant="quiet" onClick={() => setDiscarding(true)}>
                Discard…
              </Button>
            </div>
          </form>
        )
      ) : (
        <p className="text-[13px] leading-[18px] text-ink-2">
          {item.status === "filed" ? "Filed" : `Discarded (${item.resolutionNote ?? "no reason"})`} by {item.resolvedBy ?? "a teammate"}
          {item.resolvedAt ? `, ${formatIst(item.resolvedAt)}` : ""}.
          {item.leadId ? (
            <>
              {" "}
              <Link href={`/admin/leads/${item.leadId}`} className="font-medium text-ink underline underline-offset-2">
                Open the case
              </Link>
            </>
          ) : null}
        </p>
      )}
      {error ? (
        <p role="alert" className="rounded-lg border border-danger-line bg-danger-soft px-3 py-2 text-[14px] leading-5 text-danger">
          {error}
        </p>
      ) : null}
      <details>
        <summary className="cursor-pointer text-[12px] leading-4 font-medium text-ink-3">History ({item.events.length})</summary>
        <ol className="mt-1 grid gap-0.5 text-[12px] leading-4 text-ink-2">
          {item.events.map((event, index) => (
            <li key={index}>
              {formatIst(event.at)} · {event.kind === "received" ? "Received from the website" : event.kind === "filed" ? `Filed by ${event.actor ?? "a teammate"}` : `Discarded by ${event.actor ?? "a teammate"}`}
            </li>
          ))}
        </ol>
      </details>
    </li>
  );
}
