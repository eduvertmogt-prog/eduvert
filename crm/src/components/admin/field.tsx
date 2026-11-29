import { useId, type ReactNode } from "react";

/*
 * Form controls. One frame (44px, 16px text, 3:1 border), one select chevron, a visible label above,
 * and errors linked to the control with aria-describedby. Inside a sheet the controls grow to 48px.
 */
export const inputClass =
  "crm-input block w-full min-w-0 min-h-11 rounded-md border border-control bg-card px-3 text-[16px] leading-[22px] text-ink outline-none placeholder:text-ink-3 hover:border-ink-3 disabled:border-line-strong disabled:bg-sidebar disabled:text-ink-3";
/** Older name for the same frame. */
export const fieldClass = inputClass;
export const selectClass = `${inputClass} crm-select`;
export const textareaClass = `${inputClass} py-2.5`;

/** For markup that wraps its own <label>. Prefer <Field> in new code. */
export const labelClass = "grid grid-cols-[minmax(0,1fr)] gap-1.5 text-[13px] leading-[18px] font-medium text-ink-2";

export type FieldControlProps = { id: string; "aria-describedby"?: string; "aria-invalid"?: true };

export function Field({ label, hint, error, className = "", hideLabel = false, children }: { label: string; hint?: string; error?: string; className?: string; hideLabel?: boolean; children: (control: FieldControlProps) => ReactNode }) {
  const id = useId();
  const hintId = `${id}-hint`;
  const errorId = `${id}-error`;
  const describedBy = [error ? errorId : null, hint ? hintId : null].filter(Boolean).join(" ") || undefined;
  return (
    <div className={`grid grid-cols-[minmax(0,1fr)] gap-1.5 ${className}`}>
      <label htmlFor={id} className={hideLabel ? "sr-only" : "text-[13px] leading-[18px] font-medium text-ink-2"}>
        {label}
      </label>
      {children({ id, "aria-describedby": describedBy, ...(error ? { "aria-invalid": true as const } : {}) })}
      {hint ? (
        <p id={hintId} className="text-[13px] leading-[18px] text-ink-3">
          {hint}
        </p>
      ) : null}
      {error ? (
        <p id={errorId} className="text-[13px] leading-[18px] text-danger">
          {error}
        </p>
      ) : null}
    </div>
  );
}

export function SelectField({ label, hint, error, className, name, defaultValue, options }: { label: string; hint?: string; error?: string; className?: string; name: string; defaultValue?: string; options: readonly { value: string; label: string }[] }) {
  return (
    <Field label={label} hint={hint} error={error} className={className}>
      {(control) => (
        <select name={name} defaultValue={defaultValue} className={selectClass} {...control}>
          {options.map((option) => (
            <option key={option.value || "any"} value={option.value}>
              {option.label}
            </option>
          ))}
        </select>
      )}
    </Field>
  );
}

/** `prefix` is a fixed symbol inside the field (₹), not a placeholder, so it stays once something is typed. */
export function InputField({ label, hint, error, className, prefix, ...input }: { label: string; hint?: string; error?: string; className?: string; prefix?: string } & Omit<React.InputHTMLAttributes<HTMLInputElement>, "className" | "id" | "prefix">) {
  return (
    <Field label={label} hint={hint} error={error} className={className}>
      {(control) =>
        prefix ? (
          <div className="relative">
            <span aria-hidden="true" className="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-[16px] text-ink-2">
              {prefix}
            </span>
            <input className={`${inputClass} pl-7`} {...input} {...control} />
          </div>
        ) : (
          <input className={inputClass} {...input} {...control} />
        )
      }
    </Field>
  );
}
