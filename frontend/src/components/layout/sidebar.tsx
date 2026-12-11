'use client';

import { useState, useEffect, useCallback } from 'react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import {
  LayoutDashboard,
  Search,
  AlertCircle,
  AlertTriangle,
  RefreshCw,
  ShoppingCart,
  Server,
  Users,
  Settings,
  FileText,
  Phone,
  Cloud,
  LogOut,
  Menu,
  X,
  BookOpen,
  Clock,
  Workflow,
  HardDrive,
  Mail,
  Plug,
  ScrollText,
  GitBranch,
  Lock,
  CheckSquare,
  BarChart2,
  UserCheck,
  KeyRound,
  Building2,
  Sparkles,
} from 'lucide-react';
import { useAuthStore } from '@/stores/auth';

const navigation = [
  { name: 'Dashboard', href: '/dashboard', icon: LayoutDashboard },
  { name: 'Search', href: '/search', icon: Search },
  { name: 'Issues', href: '/issues', icon: AlertCircle },
  { name: 'Problems', href: '/problems', icon: AlertTriangle },
  { name: 'Changes', href: '/changes', icon: RefreshCw },
  { name: 'Service Catalog', href: '/catalog', icon: ShoppingCart },
  { name: 'Applications', href: '/applications', icon: Server },
  { name: 'Assets', href: '/assets', icon: HardDrive },
  { name: 'Knowledge Base', href: '/knowledge-base', icon: BookOpen },
  { name: 'On-Call', href: '/oncall', icon: Phone },
  { name: 'Cloud', href: '/cloud', icon: Cloud },
  { name: 'Reports', href: '/reports', icon: FileText },
  { name: 'AI Assistant', href: '/ai-settings', icon: Sparkles },
];

const adminNavigation = [
  { name: 'Users', href: '/admin/users', icon: Users },
  { name: 'SLA Policies', href: '/admin/sla', icon: Clock },
  { name: 'Workflows', href: '/admin/workflows', icon: Workflow },
  { name: 'Email Integration', href: '/admin/email', icon: Mail },
  { name: 'Integrations', href: '/admin/integrations', icon: Plug },
  { name: 'Audit Logs', href: '/admin/audit-logs', icon: ScrollText },
  { name: 'SoD Policies', href: '/admin/sod-policies', icon: GitBranch },
  { name: 'Data Security', href: '/admin/data-security', icon: Lock },
  { name: 'Maker-Checker', href: '/admin/maker-checker', icon: CheckSquare },
  { name: 'Compliance Reports', href: '/admin/compliance-reports', icon: BarChart2 },
  { name: 'Recertification', href: '/admin/access-recertification', icon: UserCheck },
  { name: 'PAM Grants', href: '/admin/pam', icon: KeyRound },
  { name: 'Vendor Risk', href: '/admin/vendor-risk', icon: Building2 },
  { name: 'Settings', href: '/admin/settings', icon: Settings },
];

interface SidebarProps {
  className?: string;
}

function NavItem({
  item,
  isActive,
  onClick,
}: {
  item: { name: string; href: string; icon: React.ElementType };
  isActive: boolean;
  onClick?: () => void;
}) {
  return (
    <Link
      href={item.href}
      onClick={onClick}
      className={`
        relative flex items-center gap-3 px-3 py-2 rounded-md text-sm transition-all duration-200 ease-spring active:scale-[0.98]
        ${
          isActive
            ? 'bg-gray-800 text-white font-medium shadow-sm'
            : 'text-gray-300 hover:bg-gray-700 hover:text-white'
        }
      `}
    >
      {isActive && (
        <span className="absolute left-1 top-1/2 -translate-y-1/2 w-1 h-4 bg-gradient-accent rounded-full" />
      )}
      <item.icon
        className={`h-[18px] w-[18px] flex-shrink-0 ${isActive ? 'text-blue-400' : 'text-gray-400'}`}
      />
      {item.name}
    </Link>
  );
}

export function Sidebar({ className = '' }: SidebarProps) {
  const pathname = usePathname();
  const { user, logout } = useAuthStore();
  const [isMobileMenuOpen, setIsMobileMenuOpen] = useState(false);

  const isAdmin = user?.roles?.includes('admin');

  const closeMobileMenu = useCallback(() => {
    setIsMobileMenuOpen(false);
  }, []);

  useEffect(() => {
    const handleEscape = (e: KeyboardEvent) => {
      if (e.key === 'Escape') closeMobileMenu();
    };
    window.addEventListener('keydown', handleEscape);
    return () => window.removeEventListener('keydown', handleEscape);
  }, [closeMobileMenu]);

  useEffect(() => {
    document.body.style.overflow = isMobileMenuOpen ? 'hidden' : 'unset';
    return () => {
      document.body.style.overflow = 'unset';
    };
  }, [isMobileMenuOpen]);

  const initials = user?.name
    ? user.name
        .split(' ')
        .map((n) => n[0])
        .slice(0, 2)
        .join('')
        .toUpperCase()
    : 'U';

  const sidebarContent = (
    <>
      {/* Logo */}
      <div className="flex items-center h-16 px-5 border-b border-gray-700">
        <div className="flex items-center gap-2.5">
          <div className="btn-gloss h-8 w-8 rounded-xl bg-gradient-accent flex items-center justify-center flex-shrink-0">
            <span className="text-xs font-bold text-white">FL</span>
          </div>
          <span className="text-xl font-bold tracking-tight text-white">FireLater</span>
        </div>
        <button
          className="ml-auto lg:hidden p-1.5 rounded-lg text-gray-400 hover:text-white hover:bg-gray-700 transition-colors duration-150"
          onClick={closeMobileMenu}
        >
          <X className="h-5 w-5" />
        </button>
      </div>

      {/* Navigation */}
      <nav className="flex-1 px-3 py-4 space-y-0.5 overflow-y-auto">
        {navigation.map((item) => (
          <NavItem
            key={item.name}
            item={item}
            isActive={pathname.startsWith(item.href)}
            onClick={closeMobileMenu}
          />
        ))}

        {isAdmin && (
          <>
            <div className="pt-4 mt-4 pb-2 border-t border-gray-700">
              <p className="px-3 text-xs font-medium uppercase tracking-wider text-gray-400">
                Administration
              </p>
            </div>
            {adminNavigation.map((item) => (
              <NavItem
                key={item.name}
                item={item}
                isActive={pathname.startsWith(item.href)}
                onClick={closeMobileMenu}
              />
            ))}
          </>
        )}
      </nav>

      {/* User footer */}
      <div className="px-3 py-3 border-t border-gray-700">
        <div className="flex items-center gap-3 px-2 py-2 rounded-lg">
          <div className="btn-gloss h-8 w-8 rounded-full bg-gradient-accent flex items-center justify-center flex-shrink-0">
            <span className="text-xs font-semibold text-white">{initials}</span>
          </div>
          <div className="flex-1 min-w-0">
            <p className="text-sm font-medium text-white truncate leading-tight">{user?.name}</p>
            <p className="text-xs text-gray-400 truncate leading-tight">{user?.email}</p>
          </div>
          <button
            onClick={() => logout()}
            className="p-1.5 rounded-lg text-gray-400 hover:text-white hover:bg-gray-700 transition-colors duration-150 flex-shrink-0"
            title="Logout"
            aria-label="Logout"
          >
            <LogOut className="h-4 w-4" />
          </button>
        </div>
      </div>
    </>
  );

  return (
    <>
      {/* Mobile menu button */}
      <button
        className="fixed top-4 left-4 z-50 lg:hidden p-2 rounded-lg bg-gray-900 text-white shadow-lg"
        onClick={() => setIsMobileMenuOpen(true)}
      >
        <Menu className="h-5 w-5" />
      </button>

      {/* Mobile backdrop */}
      {isMobileMenuOpen && (
        <div
          className="fixed inset-0 z-40 bg-black bg-opacity-50 lg:hidden"
          onClick={closeMobileMenu}
        />
      )}

      {/* Mobile sidebar */}
      <div
        className={`
          glass-dark bg-gray-900 fixed inset-y-0 left-0 z-50 my-2 ml-2 w-64 rounded-[28px]
          transform transition-all duration-300 ease-in-out lg:hidden
          ${isMobileMenuOpen ? 'translate-x-0' : '-translate-x-full'}
          ${isMobileMenuOpen ? '' : 'invisible'}
        `}
      >
        <div className="flex flex-col h-full">{sidebarContent}</div>
      </div>

      {/* Desktop sidebar */}
      <div
        className={`glass-dark bg-gray-900 hidden lg:flex lg:flex-col lg:w-64 lg:flex-shrink-0 lg:my-3 lg:ml-3 lg:rounded-[28px] ${className}`}
      >
        {sidebarContent}
      </div>
    </>
  );
}

export function MobileMenuButton() {
  return null;
}
