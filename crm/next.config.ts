import type { NextConfig } from "next";
import path from "node:path";

const nextConfig: NextConfig = {
  cacheComponents: true,
  partialPrefetching: true,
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
