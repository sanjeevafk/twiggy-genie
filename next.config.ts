import type { NextConfig } from 'next';

const nextConfig: NextConfig = {
  serverExternalPackages: ['pg', 'bcryptjs'],
  poweredByHeader: false,
};

export default nextConfig;
