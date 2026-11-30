import type { NextConfig } from "next";
import path from "node:path";

const nextConfig: NextConfig = {
  reactStrictMode: true,
  poweredByHeader: false,
  // Lets pages answer a refused request with a real HTTP 403 (forbidden()) and render forbidden.tsx.
  experimental: { authInterrupts: true },
  // The report field map and synthetic fixtures live outside src/.
  turbopack: { root: path.resolve(__dirname) },
  // The Excel writer (Phase 9) runs as plain Node.js code on the server, outside the bundle.
  serverExternalPackages: ["exceljs", "jszip"],
  // Phase 11 production settings: no MIME sniffing, no framing by other sites, and no full address
  // (which can carry business dates) sent to other sites.
  async headers() {
    return [
      {
        source: "/(.*)",
        headers: [
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "X-Frame-Options", value: "DENY" },
          { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
        ],
      },
    ];
  },
};

export default nextConfig;
