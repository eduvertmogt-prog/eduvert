"use client";

import { Check } from "lucide-react";
import { useState } from "react";
import { fieldClass } from "@/components/admin/field";
import { followUpPresets, isPastIst, istNowLocal, type FollowPreset } from "@/lib/crm/present";
import { nextWorkingDayDefault } from "@/lib/crm/rules";

/** Quick IST presets with the next working day first. Computed when a sheet opens: the clock moves between page render and tap. */
export function useWhenPresets(): FollowPreset[] {
  const [presets] = useState<FollowPreset[]>(() => {
    const now = new Date();
    const next = nextWorkingDayDefault(now);
    // The first choice names its day ("Thu 11 am"); the hint under the picker says it is the next working day.
    const [year, month, day] = next.slice(0, 10).split("-").map(Number);
    const weekday = new Intl.DateTimeFormat("en-IN", { weekday: "short", timeZone: "UTC" }).format(new Date(Date.UTC(year, month - 1, day)));
    return [{ id: "next", label: `${weekday} 11 am`, value: next }, ...followUpPresets(now).filter((preset) => preset.value !== next)];
  });
  return presets;
}

export type WhenState = { choice: string; custom: string };

export { isPastIst, istNowLocal };

/** The IST "YYYY-MM-DDTHH:mm" the follow-up actions accept, or "" when nothing is chosen. */
export function whenValue(presets: FollowPreset[], state: WhenState): string {
  if (state.choice === "custom") return state.custom;
  return presets.find((preset) => preset.id === state.choice)?.value ?? "";
}

/**
 * Follow-up time picker. `removable` adds a "No follow-up" choice (call back, other results); without it a time is required
 * (No answer, Schedule, Reschedule). Quick choices may fall on a Sunday; a time in the past is refused (decision D23). The
 * parent owns the state so it can be kept as a draft.
 */
export function WhenPicker({
  presets,
  state,
  onChange,
  removable = false,
  legend = "When",
  error,
}: {
  presets: FollowPreset[];
  state: WhenState;
  onChange: (state: WhenState) => void;
  removable?: boolean;
  legend?: string;
  error?: string;
}) {
  const options = [...(removable ? [{ id: "none", label: "No follow-up" }] : []), ...presets.map(({ id, label }) => ({ id, label })), { id: "custom", label: "Pick a time" }];
  return (
    <fieldset className="grid gap-2" aria-describedby="when-hint" aria-invalid={error ? true : undefined}>
      <legend className="mb-1 text-[13px] leading-[18px] font-medium text-ink-2">{legend}</legend>
      <div className="grid grid-cols-3 gap-x-2">
        {options.map((option) => {
          const selected = state.choice === option.id;
          return (
            <button key={option.id} type="button" aria-pressed={selected} onClick={() => onChange({ ...state, choice: option.id })} className="flex min-h-11 min-w-0 items-center text-left">
              <span
                className={`flex min-h-10 w-full min-w-0 items-center gap-1.5 rounded-md border px-2.5 text-[15px] leading-[18px] text-ink ${
                  selected ? "border-ink bg-wash font-semibold shadow-[inset_0_0_0_1px_var(--text)]" : "border-control font-medium hover:bg-rail"
                }`}
              >
                {selected ? <Check aria-hidden="true" className="h-4 w-4 shrink-0" strokeWidth={2.25} /> : null}
                <span className="min-w-0">{option.label}</span>
              </span>
            </button>
          );
        })}
      </div>
      {state.choice === "custom" ? (
        <input
          type="datetime-local"
          aria-label="Follow-up date and time, India Standard Time"
          min={istNowLocal()}
          value={state.custom}
          required
          aria-invalid={error ? true : undefined}
          aria-describedby="when-hint"
          onChange={(event) => onChange({ ...state, custom: event.currentTarget.value })}
          className={fieldClass}
        />
      ) : null}
      {error ? (
        <p id="when-hint" role="alert" className="text-[13px] leading-[18px] text-danger">
          {error}
        </p>
      ) : (
        <p id="when-hint" className="text-[13px] leading-[18px] text-ink-3">{state.choice === "next" ? "The next working day (Monday to Saturday) at 11 am, India time." : "Times are India Standard Time."}</p>
      )}
    </fieldset>
  );
}
