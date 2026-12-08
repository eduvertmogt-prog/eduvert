/**
 * Editor roles and what each may do. Kept apart from server.ts (which needs the Cloudflare runtime) so the rules can be
 * tested on their own; server.ts re-exports these and checks them on every API call (requireStaff).
 *
 *   editor:    edit and save drafts, preview (cannot publish, create or delete pages, or manage staff)
 *   publisher: also publish, unpublish, create and delete pages and posts, delete images
 *   admin:     also give and change other people's editor access
 */
export type Role = "editor" | "publisher" | "admin"
export type Capability = "edit" | "publish" | "pages" | "staff"

export const ROLE_CAPS: Record<Role, Capability[]> = {
  editor: ["edit"],
  publisher: ["edit", "publish", "pages"],
  admin: ["edit", "publish", "pages", "staff"],
}

export const can = (staff: { role: Role } | null | undefined, cap: Capability) => Boolean(staff && ROLE_CAPS[staff.role]?.includes(cap))
