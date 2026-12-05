"use client";

import { useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Button } from "@/components/admin/button";
import { Field, InputField, selectClass } from "@/components/admin/field";
import { useToast } from "@/components/admin/toast";
import { discardHeldEnquiry, editProgramme, fileHeldEnquiry } from "@/lib/crm/actions";
import { programmeIn, type Catalogue } from "@/lib/crm/programmes";
import { PHONE_MESSAGE } from "@/lib/crm/phone";
import { formatIst } from "@/lib/crm/time";
import type { HeldEnquiry } from "@/lib/db/held";

const str = (value: unknown) => (typeof value === "string" ? value : "");
const rec = (value: unknown) => (value && typeof value === "object" ? (value as Record<string, unknown>) : {});

const TEAM_NAME: Record<string, string> = { dm: "Digital Marketing", sa: "Study Abroad" };

/**
 * Each held enquiry exactly as the website sent it, why it could not be filed, and its history. Open ones can be
 * corrected and filed (under the original submission ID, keeping its notice and consent record) or discarded with a
 * reason. Nothing is ever deleted. An enquiry about a course or destination the CRM doesn't list waits for a Founder to add
 * it (decision F07); the Founder sees that prompt here.
 */
export function HeldList({ items, catalogue, founder }: { items: HeldEnquiry[]; catalogue: Catalogue; founder: boolean }) {
  return (
    <ul className="divide-y divide-line border-y border-line">
      {items.map((item) => (
        <HeldItem key={item.id} item={item} team={item.site} catalogue={catalogue} founder={founder} />
      ))}
    </ul>
  );
}

function HeldItem({ item, team, catalogue, founder }: { item: HeldEnquiry; team: string; catalogue: Catalogue; founder: boolean }) {
  const router = useRouter();
  const toast = useToast();
  const raw = item.raw;
  const contact = rec(raw.contact);
  const program = rec(raw.program);
  const attribution = rec(raw.attribution);
  const [busy, setBusy] = useState<"" | "file" | "discard">("");
  const [error, setError] = useState("");
  const [discarding, setDiscarding] = useState(false);
  const knownProgram = programmeIn(catalogue, team, str(program.slug)) ? str(program.slug) : "";
  const unknownProgram = item.problems.some((problem) => problem.field === "program unknown") && !knownProgram && str(program.slug);
  const [adding, setAdding] = useState(false);
  const intakeMonth = /^\d{4}-\d{2}/.test(str(raw.intake)) ? str(raw.intake).slice(0, 7) : "";

  async function addProgramme() {
    setAdding(true);
    setError("");
    const data = new FormData();
    data.set("team", team);
    data.set("op", "add");
    data.set("slug", str(program.slug));
    data.set("label", str(program.label) || str(program.slug));
    const result = await editProgramme(data).catch(() => ({ ok: false, error: "Connection lost. Nothing was added; try again." }));
    setAdding(false);
    if (!result.ok) return setError(result.error);
    toast.show({ text: `Added to the ${TEAM_NAME[team] ?? team} list. Now file the enquiry.`, tone: "ok" });
    router.refresh();
  }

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
        <p className="text-[15px] leading-5 font-semibold text-ink">{str(contact.name) || "No name given"}</p>
        <p className="text-[12px] leading-4 text-ink-3 tabular-nums">
          {TEAM_NAME[team] ?? team} · {str(raw.formId)} · received {formatIst(item.receivedAt)}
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

      {item.status === "open" && unknownProgram ? (
        <div role="note" className="grid gap-2 rounded-lg border border-warn-line bg-warn-soft p-3 text-[13px] leading-[18px] text-ink" data-testid="unknown-programme">
          <p>
            “{str(program.label) || str(program.slug)}” ({str(program.slug)}) is not in the {TEAM_NAME[team] ?? team} list.
            {founder ? " If it is a real new course or destination, add it, then file this enquiry." : " A Founder needs to add it before this enquiry is filed with it; or file it without a course below."}
          </p>
          {founder ? (
            <div>
              <Button variant="secondary" size="s" pending={adding} onClick={() => void addProgramme()}>
                Add to the list
              </Button>
            </div>
          ) : null}
        </div>
      ) : null}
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
            <InputField name="name" label="Name" defaultValue={str(contact.name)} hint="Leave it empty to file it as Incomplete; the owner adds it later." />
            <div className="grid gap-3 sm:grid-cols-2">
              <InputField name="phone" label="Mobile" defaultValue={str(contact.phone)} inputMode="tel" required hint={PHONE_MESSAGE} />
              <InputField name="email" label="Email" type="email" defaultValue={str(contact.email)} hint="Optional. Without it the case is Incomplete." />
            </div>
            <div className="grid gap-3 sm:grid-cols-2">
              <Field label={team === "sa" ? "Destination" : "Course"}>
                {(control) => (
                  <select name="program" defaultValue={knownProgram} className={selectClass} {...control}>
                    <option value="">Not sure yet</option>
                    {(catalogue[team] ?? []).filter((p) => p.active).map((p) => (
                      <option key={p.slug} value={p.slug}>
                        {p.label}
                      </option>
                    ))}
                  </select>
                )}
              </Field>
              <InputField
                name="intake"
                type="month"
                label="Intake"
                defaultValue={intakeMonth}
                hint={str(raw.intake) ? `As sent: “${str(raw.intake)}”. Leave empty until it is agreed on a call.` : "Leave empty until it is agreed on a call."}
              />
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
