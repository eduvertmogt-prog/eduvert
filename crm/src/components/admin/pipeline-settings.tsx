"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { ArrowDown, ArrowUp } from "lucide-react";
import { Button } from "@/components/admin/button";
import { Field, inputClass } from "@/components/admin/field";
import { useToast } from "@/components/admin/toast";
import { NeutralTag, SectionLabel } from "@/components/admin/ui";
import { editProgramme, editStage, type ActionResult } from "@/lib/crm/actions";
import { STATUS_OPTIONS, statusLabel } from "@/lib/crm/labels";
import type { StageRow } from "@/lib/db/catalogue";
import type { Catalogue } from "@/lib/crm/programmes";

function useSubmit() {
  const router = useRouter();
  const toast = useToast();
  const [busy, setBusy] = useState("");
  async function submit(key: string, action: (formData: FormData) => Promise<ActionResult>, fields: Record<string, string>): Promise<boolean> {
    setBusy(key);
    const formData = new FormData();
    for (const [name, value] of Object.entries(fields)) formData.set(name, value);
    const result = await action(formData).catch(() => ({ ok: false, error: "Connection lost. Nothing was changed. Try again." }) as ActionResult);
    setBusy("");
    if (!result.ok) {
      toast.show({ text: result.error, tone: "error" });
      return false;
    }
    if (result.notice) toast.show({ text: result.notice, tone: "ok" });
    router.refresh();
    return true;
  }
  return { busy, submit };
}

const TEAM_NAME: Record<string, string> = { dm: "Digital Marketing", sa: "Study Abroad" };

/**
 * Founders edit each workspace's stages (decision Q10): add, rename, retire, restore, and move within its part of the
 * pipeline. Not Contacted and Contact Attempted can be renamed but never retired; a retired stage stays on the cases already
 * in it. Every change is in Change history.
 */
export function StageEditor({ team, stages }: { team: string; stages: StageRow[] }) {
  const { busy, submit } = useSubmit();
  const [label, setLabel] = useState("");
  const [phase, setPhase] = useState("interested");
  return (
    <div className="border-b border-line">
      <SectionLabel>{`${TEAM_NAME[team] ?? team} stages`}</SectionLabel>
      <ul className="divide-y divide-line">
        {stages.map((stage, index) => (
          <StageItem
            key={stage.key}
            team={team}
            stage={stage}
            canUp={index > 0 && stages[index - 1].phase === stage.phase}
            canDown={index < stages.length - 1 && stages[index + 1].phase === stage.phase}
            busy={busy}
            submit={submit}
          />
        ))}
      </ul>
      <form
        className="grid gap-3 px-4 py-4 lg:grid-cols-[1fr_14rem_auto] lg:items-end lg:px-0"
        onSubmit={(event) => {
          event.preventDefault();
          void submit(`add:${team}`, editStage, { team, op: "add", label, phase }).then((ok) => {
            if (ok) setLabel("");
          });
        }}
      >
        <Field label="New stage">
          {(control) => <input value={label} maxLength={40} onChange={(event) => setLabel(event.currentTarget.value)} className={inputClass} {...control} />}
        </Field>
        <Field label="Part of the pipeline">
          {(control) => (
            <select value={phase} onChange={(event) => setPhase(event.currentTarget.value)} className={`${inputClass} crm-select`} {...control}>
              {STATUS_OPTIONS.map((option) => (
                <option key={option.value} value={option.value}>
                  {option.label}
                </option>
              ))}
            </select>
          )}
        </Field>
        <Button type="submit" variant="secondary" pending={busy === `add:${team}`} disabled={label.trim().length < 2}>
          Add stage
        </Button>
      </form>
    </div>
  );
}

function StageItem({
  team,
  stage,
  canUp,
  canDown,
  busy,
  submit,
}: {
  team: string;
  stage: StageRow;
  canUp: boolean;
  canDown: boolean;
  busy: string;
  submit: (key: string, action: (formData: FormData) => Promise<ActionResult>, fields: Record<string, string>) => Promise<boolean>;
}) {
  const [label, setLabel] = useState(stage.label);
  const key = `${team}:${stage.key}`;
  return (
    <li className="grid gap-2 px-4 py-3 lg:px-0">
      <div className="flex flex-wrap items-center gap-2">
        <span className={`t-row ${stage.active ? "" : "text-ink-3"}`}>{stage.label}</span>
        <span className="text-[12px] leading-4 text-ink-3">
          {statusLabel(stage.phase)} · {stage.cases} {stage.cases === 1 ? "case" : "cases"}
        </span>
        {stage.systemRole ? <NeutralTag>Always kept</NeutralTag> : null}
        {stage.active ? null : <NeutralTag>Retired</NeutralTag>}
      </div>
      <div className="flex flex-wrap items-end gap-2">
        <Field label={`Rename ${stage.label}`} hideLabel className="min-w-[12rem] flex-1">
          {(control) => <input value={label} maxLength={40} onChange={(event) => setLabel(event.currentTarget.value)} className={inputClass} {...control} />}
        </Field>
        <Button variant="secondary" pending={busy === `rename:${key}`} disabled={label.trim() === stage.label || label.trim().length < 2} onClick={() => void submit(`rename:${key}`, editStage, { team, op: "rename", key: stage.key, label })}>
          Rename
        </Button>
        <Button variant="quiet" aria-label={`Move ${stage.label} up`} disabled={!canUp || busy !== ""} onClick={() => void submit(`up:${key}`, editStage, { team, op: "up", key: stage.key })}>
          <ArrowUp aria-hidden="true" className="h-4 w-4" />
        </Button>
        <Button variant="quiet" aria-label={`Move ${stage.label} down`} disabled={!canDown || busy !== ""} onClick={() => void submit(`down:${key}`, editStage, { team, op: "down", key: stage.key })}>
          <ArrowDown aria-hidden="true" className="h-4 w-4" />
        </Button>
        {stage.systemRole ? null : stage.active ? (
          <Button variant="quiet" pending={busy === `retire:${key}`} onClick={() => void submit(`retire:${key}`, editStage, { team, op: "retire", key: stage.key })}>
            Retire
          </Button>
        ) : (
          <Button variant="quiet" pending={busy === `restore:${key}`} onClick={() => void submit(`restore:${key}`, editStage, { team, op: "restore", key: stage.key })}>
            Restore
          </Button>
        )}
      </div>
    </li>
  );
}

/**
 * Each team's courses or destinations, with the identifiers the websites send (decision F07). A website enquiry about one
 * that is missing waits in Needs correction until it is added here.
 */
export function ProgrammeEditor({ team, catalogue, suggested }: { team: string; catalogue: Catalogue; suggested?: { slug: string; label: string } | null }) {
  const { busy, submit } = useSubmit();
  const [slug, setSlug] = useState(suggested?.slug ?? "");
  const [label, setLabel] = useState(suggested?.label ?? "");
  const items = catalogue[team] ?? [];
  const noun = team === "sa" ? "destination" : "course";
  return (
    <div className="border-b border-line">
      <SectionLabel>{`${TEAM_NAME[team] ?? team} ${team === "sa" ? "destinations" : "courses"}`}</SectionLabel>
      <ul className="divide-y divide-line">
        {items.map((item) => (
          <li key={item.slug} className="flex flex-wrap items-center justify-between gap-2 px-4 py-2 lg:px-0">
            <span className="min-w-0">
              <span className={`t-row ${item.active ? "" : "text-ink-3"}`}>{item.label}</span>
              <span className="block text-[12px] leading-4 text-ink-3">{item.slug}</span>
            </span>
            <span className="flex items-center gap-2">
              {item.active ? null : <NeutralTag>Retired</NeutralTag>}
              <Button
                variant="quiet"
                pending={busy === `${team}:${item.slug}`}
                onClick={() => void submit(`${team}:${item.slug}`, editProgramme, { team, slug: item.slug, op: item.active ? "retire" : "restore" })}
              >
                {item.active ? "Retire" : "Restore"}
              </Button>
            </span>
          </li>
        ))}
      </ul>
      <form
        className="grid gap-3 px-4 py-4 lg:grid-cols-[1fr_1fr_auto] lg:items-end lg:px-0"
        onSubmit={(event) => {
          event.preventDefault();
          void submit(`add:${team}`, editProgramme, { team, op: "add", slug, label }).then((ok) => {
            if (ok) {
              setSlug("");
              setLabel("");
            }
          });
        }}
      >
        <Field label={`New ${noun}: name`}>
          {(control) => <input value={label} maxLength={120} onChange={(event) => setLabel(event.currentTarget.value)} className={inputClass} {...control} />}
        </Field>
        <Field label="Website page name" hint="As the website sends it, e.g. sem-course">
          {(control) => <input value={slug} maxLength={80} onChange={(event) => setSlug(event.currentTarget.value.toLowerCase())} className={inputClass} spellCheck={false} autoCapitalize="none" {...control} />}
        </Field>
        <Button type="submit" variant="secondary" pending={busy === `add:${team}`} disabled={label.trim().length < 2 || !slug.trim()}>
          Add
        </Button>
      </form>
    </div>
  );
}
