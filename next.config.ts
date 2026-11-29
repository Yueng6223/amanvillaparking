import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  /* config options here */
  cacheComponents: true,
  partialPrefetching: true,
  serverExternalPackages: ["pdfkit"],
  async redirects() {
    return [
      { source: "/admin/bookings/new", destination: "/book", permanent: true },
      { source: "/admin/settings/administrators", destination: "/admin/administrators", permanent: true },
      { source: "/admin/routes", destination: "/admin/shuttle?tab=routes", permanent: false },
      { source: "/admin/drivers", destination: "/admin/shuttle?tab=drivers", permanent: false },
      {
        source: "/admin/vehicles",
        has: [{ type: "query", key: "vehicle", value: "(?<id>[\\da-fA-F]{8}-[\\da-fA-F]{4}-[\\da-fA-F]{4}-[\\da-fA-F]{4}-[\\da-fA-F]{12})" }],
        destination: "/admin/vehicles/:id",
        permanent: false,
      },
      { source: "/admin/vehicles", destination: "/admin/shuttle?tab=vehicles", permanent: false },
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
