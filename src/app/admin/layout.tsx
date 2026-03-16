import Link from 'next/link';
import type { ReactNode } from 'react';
import UserBadge from '@/components/auth/user-badge';

export default function AdminLayout({ children }: { children: ReactNode }) {
  return (
    <div>
      <nav className="border-b border-gray-800 bg-gray-950 px-4 py-3 flex items-center gap-6">
        <span className="text-gray-500 font-mono text-xs tracking-widest uppercase">Admin</span>
        <div className="flex gap-1">
          <NavLink href="/admin/load-planning">Load Planning</NavLink>
          <NavLink href="/admin/orders">Orders</NavLink>
        </div>
        <UserBadge />
      </nav>
      <main>{children}</main>
    </div>
  );
}

function NavLink({ href, children }: { href: string; children: ReactNode }) {
  return (
    <Link href={href} className="px-3 py-1.5 rounded text-sm text-gray-300 hover:text-white hover:bg-gray-800 transition-colors">
      {children}
    </Link>
  );
}
