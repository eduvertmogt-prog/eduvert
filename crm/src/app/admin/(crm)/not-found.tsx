import { NotFoundState } from "@/components/admin/not-found-state";

/** Any unknown /admin address, inside the CRM shell. */
export default function CrmNotFound() {
  return <NotFoundState title="This page isn’t in the CRM" hint="The link may be wrong or out of date. Use the navigation, or search your leads." />;
}
