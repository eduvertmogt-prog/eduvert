import { NotFoundState } from "@/components/admin/not-found-state";

/** A lead id that does not exist (removed, or a wrong link). The tab bar stays visible. */
export default function LeadNotFound() {
  return <NotFoundState header="Lead" title="This lead isn’t in the CRM" hint="It may have been removed, or the link may be wrong. Search your leads to find it." />;
}
