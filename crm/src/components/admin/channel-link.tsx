"use client";

import type { ReactNode } from "react";
import { Phone } from "lucide-react";
import { WhatsAppIcon } from "@/components/admin/whatsapp-icon";
import { armReturnPrompt } from "@/components/admin/drafts";
import { recordChannelOpen } from "@/lib/crm/actions";
import { phoneHref, whatsAppHref } from "@/lib/crm/labels";

export function ChannelLink({
  href,
  leadId,
  channel,
  children,
  className,
  label,
}: {
  href: string;
  leadId: string;
  channel: "phone" | "whatsapp";
  children: ReactNode;
  className?: string;
  label?: string;
}) {
  return (
    <a
      href={href}
      className={className}
      aria-label={label}
      target={channel === "whatsapp" ? "_blank" : undefined}
      rel={channel === "whatsapp" ? "noopener noreferrer" : undefined}
      onClick={(event) => {
        event.stopPropagation();
        armReturnPrompt(leadId);
        void recordChannelOpen(leadId, channel);
      }}
    >
      {children}
    </a>
  );
}

const iconButton = "relative z-10 inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-md text-ink-2 hover:bg-rail active:bg-pressed";

/** Call and WhatsApp for list rows: two borderless 44px targets. Both glyphs are grey; WhatsApp turns green on hover and focus. */
export function ContactIcons({ leadId, whatsapp, name, whatsAppFromWide = false, iconClass = "h-5 w-5" }: { leadId: string; whatsapp: string; name: string; /** Glyph size classes. The table uses 16px. */ iconClass?: string; /** Dense rows drop the WhatsApp target below 400px; Call stays. */ whatsAppFromWide?: boolean }) {
  return (
    <div className="flex shrink-0 items-center">
      <ChannelLink href={phoneHref(whatsapp)} leadId={leadId} channel="phone" className={iconButton} label={`Call ${name}`}>
        <Phone aria-hidden="true" className={iconClass} strokeWidth={1.75} />
      </ChannelLink>
      <ChannelLink href={whatsAppHref(whatsapp)} leadId={leadId} channel="whatsapp" className={`${iconButton} hover:text-wa focus-visible:text-wa ${whatsAppFromWide ? "max-[399px]:hidden" : ""}`} label={`WhatsApp ${name}`}>
        <WhatsAppIcon className={iconClass} />
      </ChannelLink>
    </div>
  );
}
