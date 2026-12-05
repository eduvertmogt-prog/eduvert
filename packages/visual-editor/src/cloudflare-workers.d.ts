// The Workers runtime module that exposes bindings (KV, R2). Typed loosely; ve/server.ts narrows what it uses.
declare module "cloudflare:workers" {
  export const env: Record<string, unknown>
}
