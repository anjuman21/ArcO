import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // The workspace is real-time and client-driven, so Cache Components is off.
  cacheComponents: false,
  // Provider SDK-free server code; keep the MCP SDK and postgres driver external to the bundle.
  serverExternalPackages: ["postgres", "@modelcontextprotocol/sdk"],
  poweredByHeader: false,
  async headers() {
    return [
      {
        source: "/:path*",
        headers: [
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "Referrer-Policy", value: "same-origin" },
          { key: "X-Frame-Options", value: "DENY" },
        ],
      },
    ];
  },
  turbopack: {
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },
};

export default nextConfig;
