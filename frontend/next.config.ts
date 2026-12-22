import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  devIndicators: false,
  async rewrites() {
    const upstream = process.env.FIRELATER_INTERNAL_API_URL;
    if (!upstream) return [];
    // Published Compose can serve the web directly or through nginx.
    return ['/v1/:path*', '/scim/:path*', '/csrf-token', '/ready', '/health'].map(source => ({
      source, destination: upstream + source,
    }));
  },
};

export default async function config() {
  if (process.env.ANALYZE !== 'true') return nextConfig;
  const { default: bundleAnalyzer } = await import('@next/bundle-analyzer');
  return bundleAnalyzer({ enabled: true })(nextConfig);
}
