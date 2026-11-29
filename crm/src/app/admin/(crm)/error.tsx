"use client";

import { Button } from "@/components/admin/button";
import { EmptyState, Page, PageHeader } from "@/components/admin/ui";

/** A screen failed to render. The navigation stays; the person can try again or go to Today. */
export default function CrmError({ reset }: { error: Error; reset: () => void }) {
  return (
    <Page width="reading">
      <PageHeader title="Something went wrong" />
      <div role="alert">
        <EmptyState
          title="This page couldn’t be loaded"
          action={
            <div className="flex flex-wrap gap-2">
              <Button variant="secondary" onClick={reset}>
                Try again
              </Button>
              <Button href="/admin" variant="quiet">
                Go to Today
              </Button>
            </div>
          }
        >
          Check your connection and try again.
        </EmptyState>
      </div>
    </Page>
  );
}
