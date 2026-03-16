import type { Metadata } from 'next';
import './globals.css';
import { Providers } from '@/components/auth/providers';

export const metadata: Metadata = {
  title: 'Truck Load Optimizer',
  description: 'Load planning engine v3.0',
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body className="bg-gray-950 text-gray-100 min-h-screen font-mono text-sm">
        <Providers>{children}</Providers>
      </body>
    </html>
  );
}
