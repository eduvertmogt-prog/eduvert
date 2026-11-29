/**
 * What each team's enquiries are about, with the same identifiers the websites send (the page path), so an enquiry
 * entered by hand and one from the website file under the same programme and match the same open case.
 */
export type Programme = { kind: "course" | "destination"; slug: string; label: string };

export const PROGRAMMES: Record<"dm" | "sa", Programme[]> = {
  dm: [
    { kind: "course", slug: "digital-marketing", label: "Professional Digital Marketing Program" },
    { kind: "course", slug: "seo-course-in-navi-mumbai", label: "Advanced SEO, AEO & GEO" },
    { kind: "course", slug: "sem-course", label: "SEM & Performance Marketing" },
    { kind: "course", slug: "smm-course", label: "Social Media Marketing" },
    { kind: "course", slug: "data-analytics-python", label: "Data Analytics with Python" },
  ],
  sa: [
    { kind: "destination", slug: "study-in-united-kingdom", label: "United Kingdom" },
    { kind: "destination", slug: "study-in-usa", label: "United States" },
    { kind: "destination", slug: "study-in-canada", label: "Canada" },
    { kind: "destination", slug: "study-in-australia", label: "Australia" },
    { kind: "destination", slug: "study-in-ireland", label: "Ireland" },
    { kind: "destination", slug: "study-in-france", label: "France" },
    { kind: "destination", slug: "study-in-new-zealand", label: "New Zealand" },
  ],
};

export function programmeFor(team: string, slug: string): Programme | null {
  return (PROGRAMMES[team as "dm" | "sa"] ?? []).find((item) => item.slug === slug) ?? null;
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
