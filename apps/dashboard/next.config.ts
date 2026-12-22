import type { NextConfig } from "next";

// The configured API, plus the hosted one and local development.
const apiOrigins = [...new Set([process.env.NEXT_PUBLIC_API_URL, "https://api.sidclaw.com", "http://localhost:4000"])]
  .filter(Boolean)
  .join(" ");

const nextConfig: NextConfig = {
  output: "standalone",
  transpilePackages: ["@sidclaw/shared"],
  poweredByHeader: false,
  async headers() {
    return [
      {
        source: "/(.*)",
        headers: [
          { key: "Strict-Transport-Security", value: "max-age=31536000; includeSubDomains" },
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "X-Frame-Options", value: "SAMEORIGIN" },
          {
            key: "Content-Security-Policy",
            value: `default-src 'self'; script-src 'self' 'unsafe-inline' 'unsafe-eval'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self' data:; connect-src 'self' ${apiOrigins}; frame-ancestors 'self'`,
          },
        ],
      },
    ];
  },
};

export default nextConfig;
