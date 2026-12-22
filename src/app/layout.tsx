import type { ReactNode } from 'react';

export const metadata = { title: 'Twiggy Genie', description: 'Guardrailed food-ordering agent over MCP' };

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
