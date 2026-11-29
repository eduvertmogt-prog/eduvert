import { Check } from "lucide-react";
import type { CSSProperties, ReactNode } from "react";

/**
 * A single choice from a short list: stage, quality, call result. Real radio inputs underneath, so arrow keys and
 * screen readers work. Two looks, both flat and never the primary (blue) fill:
 *   cells      (default) separate 44px cells with a 1px control border, left-aligned. Selected = hue (or ink) border,
 *              inset ring, tint, 600 weight and a leading check. Used by sheets: What happened, Stage, Outcome, Sort.
 *   property   Sales Stage and Quality: one outlined 2x2 group (a single track when the Sales container is wide).
 *              Inactive cells stay full strength (no opacity at rest or while saving); selected adds a 2px hue ring.
 * The selected state is drawn from `input:checked + span` (see .crm-choice and .crm-seg in globals.css).
 */
export type ChoiceOption = {
  value: string;
  label: string;
  hint?: ReactNode;
  /** CSS colour for the selected text and ring, for example "var(--st-contacting)". Defaults to ink. */
  color?: string;
  /** CSS colour for the selected tint, for example "var(--st-contacting-bg)". */
  tint?: string;
  /** A 14px glyph shown before the label while unselected. It is replaced by a check when selected. */
  glyph?: ReactNode;
};

export function ChoiceGroup({
  legend,
  name,
  options,
  value,
  onChange,
  disabled = false,
  hideLegend = false,
  columns,
  suffix,
  variant = "cells",
  legendIcon,
}: {
  legend: string;
  name: string;
  options: readonly ChoiceOption[];
  value: string;
  onChange: (value: string) => void;
  disabled?: boolean;
  hideLegend?: boolean;
  columns?: 2 | 4;
  suffix?: ReactNode;
  variant?: "cells" | "property";
  /** Property variant only: a 14px icon beside the label when the Sales block is wide. */
  legendIcon?: ReactNode;
}) {
  const property = variant === "property";
  const cellClass = property ? "crm-seg-cell" : "crm-choice";
  return (
    <fieldset disabled={disabled} className={`min-w-0 ${property ? "crm-seg-field" : ""}`}>
      {property ? (
        <>
          <legend className="sr-only">{legend}</legend>
          <span aria-hidden="true" className="crm-seg-lab">
            {legendIcon}
            {legend}
          </span>
        </>
      ) : (
        <legend className={hideLegend ? "sr-only" : "mb-1.5 flex w-full items-baseline gap-2 text-[13px] leading-[18px] font-medium text-ink-2"}>
          {legend}
          {suffix ? <span className="text-[12px] leading-4 font-medium text-ink-3">{suffix}</span> : null}
        </legend>
      )}
      <div className={property ? `crm-seg ${options.length > 4 ? "crm-seg-many" : ""}` : `grid gap-2 ${columns === 4 ? "grid-cols-2 sm:grid-cols-4" : columns === 2 ? "grid-cols-2" : "grid-cols-2 min-[420px]:grid-cols-4"}`}>
        {options.map((option) => {
          const style = { "--c": option.color ?? "var(--text)", "--cb": option.tint ?? "var(--bg-subtle)" } as CSSProperties;
          return (
            <label key={option.value} className="relative min-w-0">
              <input type="radio" name={name} value={option.value} checked={value === option.value} onChange={() => onChange(option.value)} className="peer sr-only" />
              <span className={cellClass} style={style}>
                {option.glyph ? (
                  <span className="crm-slot" aria-hidden="true">
                    <span className="crm-slot-glyph">{option.glyph}</span>
                    <Check className="crm-slot-check h-4 w-4" strokeWidth={2.25} />
                  </span>
                ) : (
                  <Check aria-hidden="true" className="crm-slot-check h-4 w-4 shrink-0" strokeWidth={2.25} />
                )}
                <span className="min-w-0">{option.label}</span>
              </span>
            </label>
          );
        })}
      </div>
    </fieldset>
  );
}
