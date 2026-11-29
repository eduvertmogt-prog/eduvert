import { notFound } from "next/navigation";

/** Any other /admin address renders the in-shell not-found page instead of the bare framework 404. */
export default function MissingPage() {
  notFound();
}
