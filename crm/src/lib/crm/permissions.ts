import type { PermissionKey } from "@/lib/crm/access";
import { can, type PermissionHolder } from "@/lib/crm/rules";

export { actorOf, can, canEditLead, isFounder, type Actor, type PermissionHolder } from "@/lib/crm/rules";
export type { Role as CrmRole } from "@/lib/crm/access";

type Holder = Pick<PermissionHolder, "permissions">;

export function canManageTeam(holder: Holder): boolean {
  return can(holder, "admin.team");
}

export function canExportLeads(holder: Holder): boolean {
  return can(holder, "leads.export");
}

export function canReassign(holder: Holder): boolean {
  return can(holder, "team.assign");
}

/** Recording a call, qualification or payment is part of working a lead; the database checks ownership. */
export function canRecordCrmOutcome(holder: Holder): boolean {
  void holder;
  return true;
}

export function canClaimLeads(holder: Holder): boolean {
  return can(holder, "leads.claim");
}

export function canClaim(assignedTo: string | null): boolean {
  return assignedTo === null;
}

export function hasPermission(holder: Holder, key: PermissionKey): boolean {
  return can(holder, key);
}

export type AttentionItem = { leadId: string; rank: number };

export function dedupeAttention<T extends { leadId: string }>(items: T[]): T[] {
  const seen = new Set<string>();
  const unique: T[] = [];
  for (const item of items) {
    if (seen.has(item.leadId)) continue;
    seen.add(item.leadId);
    unique.push(item);
  }
  return unique;
}
