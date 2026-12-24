/** @type {import('next').NextConfig} */
const nextConfig = {
  reactStrictMode: true,
  async rewrites() {
    return [
      {
        source: "/api/:path*",
        destination: `${process.env.API_BASE || "http://localhost:3001"}/api/:path*`,
      },
      {
        source: "/mcp/:path*",
        destination: `${process.env.API_BASE || "http://localhost:3001"}/mcp/:path*`,
      },
    ];
  },
};

module.exports = nextConfig;
