import { Button } from "@/components/admin/button";
import { EmptyState, Page, PageHeader } from "@/components/admin/ui";

/** Shown inside the CRM shell, so the navigation stays on screen. */
export function NotFoundState({ title, hint, header = "Not found" }: { title: string; hint: string; header?: string }) {
  return (
    <Page width="reading">
      <PageHeader title={header} />
      <EmptyState
        title={title}
        action={
          <div className="flex flex-wrap gap-2">
            <Button href="/admin/leads" variant="secondary">
              Back to leads
            </Button>
            <Button href="/admin" variant="quiet">
              Go to Today
            </Button>
          </div>
        }
      >
        {hint}
      </EmptyState>
    </Page>
  );
}
