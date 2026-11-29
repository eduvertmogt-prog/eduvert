import { receiveQueueStatus } from "@/lib/intake/queue-status";

/** A website's retry-queue report, signed with its intake key. */
export async function POST(request: Request): Promise<Response> {
  return receiveQueueStatus(request);
}
