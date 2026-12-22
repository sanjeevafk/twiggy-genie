import type { Metadata, Viewport } from 'next';
import type { ReactNode } from 'react';
import './globals.css';

export const metadata: Metadata = {
  title: 'Twiggy Genie — guardrailed food ordering',
  description: 'A food-ordering agent with code-enforced allergen, diet and budget guardrails, confirmation ids and an MCP endpoint.',
};

export const viewport: Viewport = {
  themeColor: '#16281f',
  width: 'device-width',
  initialScale: 1,
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
