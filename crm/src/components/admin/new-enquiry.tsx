"use client";

import { useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { Plus, Trash2 } from "lucide-react";
import { Button } from "@/components/admin/button";
import { ChoiceGroup } from "@/components/admin/choice";
import { Field, InputField, inputClass, selectClass, textareaClass } from "@/components/admin/field";
import { Sheet } from "@/components/admin/sheet";
import { useToast } from "@/components/admin/toast";
import { createManualEnquiry, type ManualEnquiryResult } from "@/lib/crm/actions";
import { CHANNELS, PROGRAMMES } from "@/lib/crm/programmes";

const TEAM_NAME: Record<string, string> = { dm: "Digital Marketing", sa: "Study Abroad" };
type StudentRow = { key: number; name: string; program: string; intake: string };

/**
 * Enquiries that arrive by phone, in person or by any route other than the websites. The person who got in touch is
 * entered once; they can be the student, or a parent (or guardian, sibling) enquiring for one or more students, each
 * with their own course or destination and intake. Saving uses the same matching as website enquiries.
 */
export function NewEnquiryButton({ workspace }: { workspace: string | null }) {
  const [open, setOpen] = useState(false);
  if (!workspace) return null;
  return (
    <>
      <Button variant="secondary" size="s" onClick={() => setOpen(true)} data-testid="new-enquiry">
        <Plus aria-hidden="true" className="h-4 w-4" />
        New enquiry
      </Button>
      {open ? <NewEnquirySheet team={workspace} onClose={() => setOpen(false)} /> : null}
    </>
  );
}

/** Always saves into the current workspace, shown at the top of the sheet and on the Save button. */
function NewEnquirySheet({ team, onClose }: { team: string; onClose: () => void }) {
  const router = useRouter();
  const toast = useToast();
  // One ID for this entry, kept until it is saved: pressing Save again cannot create a second copy.
  const entryId = useRef<string>(crypto.randomUUID());
  const nextKey = useRef(1);
  const [channel, setChannel] = useState("phone_call");
  const [forWhom, setForWhom] = useState<"self" | "other">("self");
  const [relationship, setRelationship] = useState("parent");
  const [students, setStudents] = useState<StudentRow[]>([{ key: 0, name: "", program: "", intake: "" }]);
  const [assignToMe, setAssignToMe] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const programmes = PROGRAMMES[team as "dm" | "sa"] ?? [];
  const programmeLabel = team === "sa" ? "Destination" : "Course";

  function update(key: number, patch: Partial<StudentRow>) {
    setStudents((rows) => rows.map((row) => (row.key === key ? { ...row, ...patch } : row)));
  }

  async function save(form: HTMLFormElement) {
    setBusy(true);
    setError("");
    const data = new FormData(form);
    data.set("entryId", entryId.current);
    data.set("team", team);
    data.set("channel", channel);
    data.set("forWhom", forWhom);
    data.set("relationship", relationship);
    data.set("assignToMe", String(assignToMe));
    data.set("students", JSON.stringify((forWhom === "self" ? students.slice(0, 1) : students).map(({ name, program, intake }) => ({ name, program, intake }))));
    const result: ManualEnquiryResult = await createManualEnquiry(data).catch(() => ({ ok: false, error: "Connection lost. Nothing new was saved twice; press Save again." }));
    setBusy(false);
    if (!result.ok) {
      setError(result.error);
      return;
    }
    const created = result.created ?? [];
    const flagged = created.some((item) => item.outcome === "conflict");
    const existing = created.filter((item) => item.outcome === "existing_case" || item.outcome === "duplicate").length;
    toast.show({
      text: [
        created.length === 1 ? `Enquiry ${created[0].reference} saved.` : `${created.length} enquiries saved.`,
        existing ? `${existing === created.length ? "Added to the open case" : `${existing} added to open cases`}.` : "",
        flagged ? "Flagged for review: the details match someone else." : "",
      ].filter(Boolean).join(" "),
      tone: flagged ? "error" : "ok",
    });
    onClose();
    if (created.length === 1 && created[0].leadId) router.push(`/admin/leads/${created[0].leadId}`);
    else router.refresh();
  }

  return (
    <Sheet
      title="New enquiry"
      subtitle="A call, a walk-in, or any enquiry that didn’t come through the website"
      open
      onClose={onClose}
      footer={
        <Button variant="primary" size="l" block className="lg:w-auto" pending={busy} type="submit" form="new-enquiry-form">
          {forWhom === "other" && students.length > 1 ? `Save ${students.length} enquiries to ${TEAM_NAME[team] ?? team}` : `Save to ${TEAM_NAME[team] ?? team}`}
        </Button>
      }
    >
      <form
        id="new-enquiry-form"
        className="grid gap-5"
        onSubmit={(event) => {
          event.preventDefault();
          void save(event.currentTarget);
        }}
      >
        <p className="flex items-center gap-2 rounded-lg border border-line-strong bg-sidebar px-3 py-2 text-[14px] leading-5 text-ink" data-testid="enquiry-workspace">
          <span className="text-ink-2">Saving to</span>
          <strong className="font-semibold">{TEAM_NAME[team] ?? team}</strong>
          <span className="text-ink-3">· switch workspace to save elsewhere</span>
        </p>
        <Field label="How did they get in touch?">
          {(control) => (
            <select value={channel} onChange={(event) => setChannel(event.currentTarget.value)} className={selectClass} {...control}>
              {CHANNELS.map((item) => (
                <option key={item.value} value={item.value}>
                  {item.label}
                </option>
              ))}
            </select>
          )}
        </Field>

        <fieldset className="grid gap-3">
          <legend className="mb-1 text-[13px] leading-[18px] font-semibold text-ink">Who got in touch</legend>
          <InputField name="contactName" label="Name" required autoComplete="off" />
          <div className="grid gap-3 sm:grid-cols-2">
            <InputField name="contactPhone" label="Mobile" inputMode="tel" autoComplete="off" hint="Outside India, start with +. Mobile or email is required." />
            <InputField name="contactEmail" label="Email" type="email" autoComplete="off" />
          </div>
        </fieldset>

        <ChoiceGroup legend="The enquiry is for" name="for-whom" columns={2} options={[{ value: "self", label: "Themselves" }, { value: "other", label: "Someone else" }]} value={forWhom} onChange={(value) => setForWhom(value === "other" ? "other" : "self")} />
        {forWhom === "other" ? (
          <Field label="They are the student’s">
            {(control) => (
              <select value={relationship} onChange={(event) => setRelationship(event.currentTarget.value)} className={selectClass} {...control}>
                <option value="parent">Parent</option>
                <option value="guardian">Guardian</option>
                <option value="sibling">Sibling</option>
                <option value="other">Other</option>
              </select>
            )}
          </Field>
        ) : null}

        <div className="grid gap-3">
          {(forWhom === "self" ? students.slice(0, 1) : students).map((row, index) => (
            <fieldset key={row.key} className="grid gap-3 rounded-lg border border-line p-3" data-testid="student-row">
              <legend className="px-1 text-[13px] leading-[18px] font-semibold text-ink">{forWhom === "self" ? "What they’re asking about" : `Student ${index + 1}`}</legend>
              {forWhom === "other" ? (
                <Field label="Student’s name">{(control) => <input value={row.name} onChange={(event) => update(row.key, { name: event.currentTarget.value })} className={inputClass} required autoComplete="off" {...control} />}</Field>
              ) : null}
              <div className="grid gap-3 sm:grid-cols-2">
                <Field label={programmeLabel}>
                  {(control) => (
                    <select value={row.program} onChange={(event) => update(row.key, { program: event.currentTarget.value })} className={selectClass} {...control}>
                      <option value="">Not sure yet</option>
                      {programmes.map((item) => (
                        <option key={item.slug} value={item.slug}>
                          {item.label}
                        </option>
                      ))}
                    </select>
                  )}
                </Field>
                <Field label="Intake" hint="e.g. Sep 2027">{(control) => <input value={row.intake} maxLength={40} onChange={(event) => update(row.key, { intake: event.currentTarget.value })} className={inputClass} autoComplete="off" {...control} />}</Field>
              </div>
              {forWhom === "other" && students.length > 1 ? (
                <div>
                  <Button variant="quiet" size="s" onClick={() => setStudents((rows) => rows.filter((item) => item.key !== row.key))}>
                    <Trash2 aria-hidden="true" className="h-4 w-4" />
                    Remove student
                  </Button>
                </div>
              ) : null}
            </fieldset>
          ))}
          {forWhom === "other" && students.length < 6 ? (
            <div>
              <Button variant="secondary" size="s" onClick={() => setStudents((rows) => [...rows, { key: (nextKey.current += 1), name: "", program: "", intake: "" }])} data-testid="add-student">
                <Plus aria-hidden="true" className="h-4 w-4" />
                Add another student
              </Button>
            </div>
          ) : null}
        </div>

        <Field label="Note" hint="Optional. What they asked, when to call back.">
          {(control) => <textarea name="note" rows={3} maxLength={2000} className={textareaClass} {...control} />}
        </Field>
        <label className="flex min-h-11 items-center gap-3 text-[14px] leading-5 text-ink">
          <input type="checkbox" checked={assignToMe} onChange={(event) => setAssignToMe(event.currentTarget.checked)} className="h-5 w-5 accent-brand" />
          Assign to me (otherwise it waits, unclaimed, for the team)
        </label>
        {error ? (
          <p role="alert" className="rounded-lg border border-danger-line bg-danger-soft px-3 py-2 text-[14px] leading-5 text-danger">
            {error}
          </p>
        ) : null}
      </form>
    </Sheet>
  );
}
