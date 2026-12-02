/**
 * Each website reports its retry queue every 5 minutes. It counts as Connected while its last report is recent; a warning
 * appears only after two reports in a row are missed (with a little grace), and also when a site has never reported at all
 * (decisions D28, D46). A new report clears it.
 */
export const REPORT_EVERY_MINUTES = 5;
export const CONNECTED_WITHIN_MINUTES = 2 * REPORT_EVERY_MINUTES + 2;

export type QueueHealth = { site: string; reportedAt: string | null; pending: number; oldestPendingAt: string | null; rejected: number; lastError: string | null };

export type SiteHealth = QueueHealth & {
  /** connected: reported recently; missed: two or more reports missed; never: no report has ever arrived. */
  state: "connected" | "missed" | "never";
};

export function siteHealth(site: string, queue: QueueHealth | null, now: number = Date.now()): SiteHealth {
  if (!queue?.reportedAt) return { site, reportedAt: null, pending: 0, oldestPendingAt: null, rejected: 0, lastError: null, state: "never" };
  const age = now - new Date(queue.reportedAt).getTime();
  return { ...queue, site, state: age <= CONNECTED_WITHIN_MINUTES * 60 * 1000 ? "connected" : "missed" };
}
