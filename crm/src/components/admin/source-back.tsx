"use client";

import { useSearchParams } from "next/navigation";
import { BackButton } from "@/components/admin/back-button";
import { parseSource, sourceBack } from "@/lib/crm/source";

/** Back goes to the list the lead was opened from (Today, Leads with its filters, Follow-ups), named as such. */
export function SourceBack() {
  const params = useSearchParams();
  const { label, href } = sourceBack(parseSource(params));
  return <BackButton fallback={href} label={label} />;
}
