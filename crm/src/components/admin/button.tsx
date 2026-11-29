import Link from "next/link";
import type { ButtonHTMLAttributes, ReactNode } from "react";

/*
 * One button. Brand blue is the only filled action colour.
 *   primary      brand fill, white text. At most one per screen or sheet.
 *   secondary    surface and border.
 *   quiet        text only (Move, Show, Export, Schedule).
 *   destructive  secondary shape with danger text. Opens the confirming step; it never confirms.
 *   danger       danger-fill. Only the final confirm inside a destructive sheet.
 * Sizes: l = 48 (sheet footers, action bar), m = 44 (default), s = 44 on touch screens and 36 from 1024px.
 * While pending the button keeps its label, shows a spinner and says "Saving…" to screen readers.
 * Buttons are content-width. Pass `block` for a full-width button (sheet footers on a phone).
 */
export type ButtonVariant = "primary" | "secondary" | "quiet" | "destructive" | "danger";
export type ButtonSize = "l" | "m" | "s";

const VARIANT: Record<ButtonVariant, string> = {
  primary: "bg-brand font-semibold text-white hover:bg-brand-hover active:bg-brand-press",
  secondary: "border border-line-strong bg-card font-medium text-ink hover:bg-rail active:bg-pressed",
  quiet: "font-medium text-ink-2 hover:bg-rail active:bg-pressed",
  destructive: "border border-danger-line bg-card font-semibold text-danger hover:bg-danger-soft active:bg-danger-soft",
  danger: "bg-danger-fill font-semibold text-white hover:brightness-95 active:brightness-90",
};

const SIZE: Record<ButtonSize, string> = {
  l: "min-h-12 px-5 text-[15px] leading-5",
  m: "min-h-11 px-4 text-[15px] leading-5 lg:text-[14px]",
  // 44px on a touch screen; 36px only where a pointer is the main input.
  s: "min-h-11 px-3 text-[14px] leading-5 lg:min-h-9",
};

export function buttonClass({ variant = "secondary", size = "m", block = false, className = "" }: { variant?: ButtonVariant; size?: ButtonSize; block?: boolean; className?: string } = {}): string {
  return `inline-flex items-center justify-center gap-2 rounded-md whitespace-nowrap select-none transition-colors duration-100 disabled:pointer-events-none disabled:opacity-45 ${SIZE[size]} ${VARIANT[variant]} ${block ? "w-full" : ""} ${className}`.trim();
}

export function Spinner({ onInk = false }: { onInk?: boolean }) {
  return <span aria-hidden="true" className={`h-4 w-4 shrink-0 animate-spin rounded-full border-2 ${onInk ? "border-white/40 border-t-white" : "border-line-strong border-t-ink"}`} />;
}

type ButtonProps = {
  variant?: ButtonVariant;
  size?: ButtonSize;
  block?: boolean;
  /** Shows a spinner and keeps the label. The button is disabled while pending. */
  pending?: boolean;
  /** Renders a link that looks like a button. */
  href?: string;
  replace?: boolean;
  scroll?: boolean;
  children: ReactNode;
} & Omit<ButtonHTMLAttributes<HTMLButtonElement>, "children">;

export function Button({ variant = "secondary", size = "m", block = false, pending = false, href, replace, scroll, className = "", children, disabled, type = "button", ...rest }: ButtonProps) {
  const classes = buttonClass({ variant, size, block, className });
  if (href) {
    return (
      <Link href={href} replace={replace} scroll={scroll} className={classes}>
        {children}
      </Link>
    );
  }
  return (
    <button type={type} disabled={pending || disabled} aria-busy={pending || undefined} className={classes} {...rest}>
      {pending ? (
        <>
          <Spinner onInk={variant === "primary" || variant === "danger"} />
          <span className="sr-only">Saving…</span>
        </>
      ) : null}
      {children}
    </button>
  );
}
