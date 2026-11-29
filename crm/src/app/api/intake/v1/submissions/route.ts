import { receiveSubmission } from "@/lib/intake/receive";

/** Website enquiries, signed per site. See src/lib/intake/receive.ts for the contract. */
export async function POST(request: Request): Promise<Response> {
  return receiveSubmission(request);
}
