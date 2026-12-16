import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // Standalone output for the Docker image (see Dockerfile): bundles only
  // the production dependencies the server actually needs.
  output: "standalone",
  cacheComponents: true,
  partialPrefetching: true,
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
