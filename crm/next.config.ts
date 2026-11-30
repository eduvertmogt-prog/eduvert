import type { NextConfig } from "next";
import path from "node:path";

const nextConfig: NextConfig = {
  // Cache Components are off: every CRM screen is per-person and loaded fresh, and on Cloudflare (vinext) they would
  // need a shared page cache. Nothing in the CRM uses "use cache".
  experimental: {
    // Revisiting a CRM screen within 30s reuses the rendered page instead of waiting on the server.
    // Every CRM mutation calls revalidatePath, which clears this client cache at once, so a user never
    // sees their own change go stale. Teammates' changes appear within 30s or on refresh.
    staleTimes: { dynamic: 30 },
  },
  turbopack: {
    root: path.join(process.cwd()),
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },
};

export default nextConfig;
