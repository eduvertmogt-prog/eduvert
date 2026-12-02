"use client";

import { useEffect, useRef, useState, useTransition } from "react";
import { usePathname, useRouter } from "next/navigation";
import { Check, ChevronsUpDown } from "lucide-react";
import { useToast } from "@/components/admin/toast";
import { switchWorkspace } from "@/lib/crm/actions";

import { WORKSPACE_NAME } from "@/lib/crm/workspaces";
export { WORKSPACE_NAME };
/** Each workspace's mark: a colour and initials, so the current one is recognisable at a glance. */
const MARK: Record<string, { initials: string; className: string }> = {
  dm: { initials: "DM", className: "bg-[#1d4ed8] text-white" },
  sa: { initials: "SA", className: "bg-[#0f766e] text-white" },
  all: { initials: "2", className: "bg-ink text-white" },
};

function Mark({ team, size = 28 }: { team: string; size?: number }) {
  const mark = MARK[team] ?? { initials: team.slice(0, 2).toUpperCase(), className: "bg-ink text-white" };
  return (
    <span aria-hidden="true" style={{ width: size, height: size }} className={`inline-grid shrink-0 place-items-center rounded-md text-[11px] font-bold tracking-wide ${mark.className}`}>
      {mark.initials}
    </span>
  );
}

/**
 * The workspace selector (like an ad-account switcher): which team's enquiries, queues, stages and counts the CRM shows.
 * Someone with one team sees its name and no menu. Switching from a case page goes back to that section's list, since the
 * case belongs to the other workspace.
 */
export function WorkspaceSwitcher({ current, options, variant }: { current: string; options: string[]; variant: "rail" | "bar" }) {
  const router = useRouter();
  const pathname = usePathname() ?? "/admin";
  const toast = useToast();
  const [open, setOpen] = useState(false);
  // The chosen workspace shows at once; once the server answers (a new `current`), the prop takes over again.
  const [chosen, setChosen] = useState<{ from: string; to: string } | null>(null);
  const shown = chosen && chosen.from === current ? chosen.to : current;
  const [pending, startTransition] = useTransition();
  const root = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const close = (event: MouseEvent | KeyboardEvent) => {
      if (event instanceof KeyboardEvent ? event.key === "Escape" : !root.current?.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener("mousedown", close);
    document.addEventListener("keydown", close);
    return () => {
      document.removeEventListener("mousedown", close);
      document.removeEventListener("keydown", close);
    };
  }, [open]);

  const name = WORKSPACE_NAME[shown] ?? shown;
  const label = (
    <span className="flex min-w-0 items-center gap-2.5">
      <Mark team={shown} size={variant === "rail" ? 28 : 24} />
      <span className="min-w-0 text-left">
        <span className="block text-[11px] leading-[14px] font-medium text-ink-3">Workspace</span>
        <span className="block truncate text-[14px] leading-[18px] font-semibold text-ink" data-testid="workspace-name">{name}</span>
      </span>
    </span>
  );
  if (options.length <= 1) return <div className={variant === "rail" ? "px-3 py-2" : "px-4 py-1.5"}>{label}</div>;

  function choose(team: string) {
    setOpen(false);
    if (team === shown) return;
    setChosen({ from: current, to: team });
    startTransition(async () => {
      const result = await switchWorkspace(team);
      if (!result.ok) {
        setChosen(null);
        toast.show({ text: result.error, tone: "error" });
        return;
      }
      // A case belongs to one workspace: leave it for that section's list in the new workspace.
      if (/\/admin\/leads\/[^/]+$/.test(pathname)) router.push("/admin/leads");
      router.refresh();
    });
  }

  return (
    <div ref={root} className={`relative ${variant === "rail" ? "px-2 py-1.5" : "px-2 py-1"}`}>
      <button
        type="button"
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-busy={pending}
        data-testid="workspace-switcher"
        onClick={() => setOpen((value) => !value)}
        className="flex min-h-11 w-full items-center justify-between gap-2 rounded-lg border border-line-strong bg-card px-2 py-1.5 hover:bg-rail"
      >
        {label}
        <ChevronsUpDown aria-hidden="true" className="h-4 w-4 shrink-0 text-ink-3" />
      </button>
      {open ? (
        <ul role="listbox" aria-label="Workspace" className="absolute inset-x-2 top-full z-50 mt-1 grid gap-0.5 rounded-lg border border-line bg-card p-1 shadow-lg">
          {options.map((team) => (
            <li key={team}>
              <button
                type="button"
                role="option"
                aria-selected={team === shown}
                onClick={() => choose(team)}
                className="flex min-h-11 w-full items-center justify-between gap-2 rounded-md px-2 text-left hover:bg-rail"
              >
                <span className="flex items-center gap-2.5">
                  <Mark team={team} size={24} />
                  <span className="text-[14px] leading-5 font-medium text-ink">{WORKSPACE_NAME[team] ?? team}</span>
                </span>
                {team === shown ? <Check aria-hidden="true" className="h-4 w-4 text-brand" /> : null}
              </button>
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}

/** On a case page: the CRM follows the case into its own workspace (for someone allowed to open it). */
export function FollowWorkspace({ team, current }: { team: string; current: string | null }) {
  const router = useRouter();
  useEffect(() => {
    if (!team || team === current) return;
    void switchWorkspace(team).then((result) => {
      if (result.ok) router.refresh();
    });
  }, [team, current, router]);
  return null;
}
