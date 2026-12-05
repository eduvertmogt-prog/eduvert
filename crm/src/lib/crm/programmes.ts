/**
 * What each team's enquiries are about. The list itself is the CRM's catalogue (table crm_programmes, decision F07): it
 * uses the same identifiers the websites send (the page path), so an enquiry entered by hand and one from the website file
 * under the same programme. A website enquiry about a course or destination the catalogue does not have is held in Needs
 * correction until a Founder adds it. Founders add and retire entries in Settings.
 */
export type Programme = { kind: "course" | "destination"; slug: string; label: string; active: boolean };

/** Every team's catalogue, keyed by team. */
export type Catalogue = Record<string, Programme[]>;

export function programmeIn(catalogue: Catalogue, team: string, slug: string): Programme | null {
  return (catalogue[team] ?? []).find((item) => item.slug === slug && item.active) ?? null;
}

/** How an enquiry reached EduVert when staff enter it (the websites are "website"). */
export const CHANNELS = [
  { value: "phone_call", label: "Phone call" },
  { value: "walk_in", label: "Walk-in" },
  { value: "whatsapp", label: "WhatsApp" },
  { value: "email", label: "Email" },
  { value: "referral", label: "Referral" },
  { value: "event", label: "Event or seminar" },
  { value: "other", label: "Other" },
] as const;
