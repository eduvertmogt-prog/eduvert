import { can, type PermissionHolder } from "@/lib/crm/rules";

export { actorOf, can, canEditLead, isFounder, type Actor, type PermissionHolder } from "@/lib/crm/rules";
export type { Role as CrmRole } from "@/lib/crm/access";

type Holder = Pick<PermissionHolder, "permissions">;

export function canExportLeads(holder: Holder): boolean {
  return can(holder, "leads.export");
}

export function canClaim(assignedTo: string | null): boolean {
  return assignedTo === null;
}
