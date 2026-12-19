import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  transpilePackages: ["@mag3lab/shared-types"],
  eslint: {
    // Lint is run as a separate check; production builds must not depend on it.
    ignoreDuringBuilds: true,
  },
  poweredByHeader: false,
};

export default nextConfig;
