import { errorResponse } from "./server"

/** Sign-in through the CRM: not configured yet (see the staff access step). */
export const ssoRoute = {
  GET: async (request: Request) => {
    try {
      void request
      return Response.json({ enabled: false, label: "CRM" }, { headers: { "cache-control": "no-store" } })
    } catch (error) {
      return errorResponse(error)
    }
  },
}
