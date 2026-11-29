/**
 * Next keeps visited routes mounted but hidden, so an id like "crm-main" can exist more than once in the document.
 * The one the user can see is the one with a layout box.
 */
export function visibleMain(): HTMLElement | null {
  const candidates = document.querySelectorAll<HTMLElement>("main#crm-main");
  for (const element of candidates) if (element.getClientRects().length > 0) return element;
  return null;
}
