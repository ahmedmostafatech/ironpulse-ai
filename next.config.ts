import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // The route reads this shared source at runtime, including in traced deploys.
  outputFileTracingIncludes: {
    "/demo": ["./demo/ui-preview.html"],
  },
  async headers() {
    return [
      {
        source: "/:path*",
        headers: [
          { key: "X-Frame-Options", value: "DENY" },
          { key: "X-Content-Type-Options", value: "nosniff" },
          {
            key: "Referrer-Policy",
            value: "strict-origin-when-cross-origin",
          },
        ],
      },
    ];
  },
};

export default nextConfig;
