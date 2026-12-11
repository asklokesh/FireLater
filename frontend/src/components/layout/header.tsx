'use client';

import { useState, useEffect, useRef } from 'react';
import { Bell, Search, Plus, ChevronDown } from 'lucide-react';
import { useAuthStore } from '@/stores/auth';
import Link from 'next/link';
import { useRouter } from 'next/navigation';

export function Header() {
  const { user } = useAuthStore();
  const router = useRouter();
  const [searchText, setSearchText] = useState('');
  const [showNotifications, setShowNotifications] = useState(false);
  const [showCreateMenu, setShowCreateMenu] = useState(false);
  const createRef = useRef<HTMLDivElement>(null);
  const notifRef = useRef<HTMLDivElement>(null);

  const initials = user?.name
    ? user.name
        .split(' ')
        .map((n) => n[0])
        .slice(0, 2)
        .join('')
        .toUpperCase()
    : 'U';

  // Close dropdowns on outside click
  useEffect(() => {
    function handleClick(e: MouseEvent) {
      if (createRef.current && !createRef.current.contains(e.target as Node)) {
        setShowCreateMenu(false);
      }
      if (notifRef.current && !notifRef.current.contains(e.target as Node)) {
        setShowNotifications(false);
      }
    }
    document.addEventListener('mousedown', handleClick);
    return () => document.removeEventListener('mousedown', handleClick);
  }, []);

  return (
    <header className="glass bg-white sticky top-3 z-30 mx-3 mt-3 flex h-16 items-center justify-between border-b rounded-[24px] pl-16 pr-4 lg:px-5">
      {/* Search */}
      <div className="flex items-center flex-1 max-w-md">
        <div className="relative w-full">
          <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-gray-400 pointer-events-none" />
          <input
            type="text"
            aria-label="Search everything"
            placeholder="Search issues, changes, applications..."
            value={searchText}
            onChange={(e) => setSearchText(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                const q = searchText.trim();
                router.push(q ? `/search?q=${encodeURIComponent(q)}` : '/search');
              }
            }}
            className="w-full pl-9 pr-4 py-2 bg-surface/70 border border-border rounded-full text-sm text-foreground placeholder:text-muted
              transition-all duration-200 focus:bg-surface focus:outline-none focus:border-blue-500 focus:ring-2 focus:ring-blue-500"
          />
        </div>
      </div>

      {/* Actions */}
      <div className="flex items-center gap-2 ml-4">
        {/* Create button */}
        <div ref={createRef} className="relative">
          <button
            onClick={() => setShowCreateMenu(!showCreateMenu)}
            className="btn-gloss flex items-center gap-1.5 px-4 py-2 text-sm font-semibold text-white bg-blue-600 rounded-xl
              hover:bg-blue-700 transition-all duration-200 ease-spring active:scale-95"
          >
            <Plus className="h-4 w-4" />
            Create
            <ChevronDown className="h-3.5 w-3.5 opacity-70" />
          </button>
          {showCreateMenu && (
            <div className="glass-strong animate-in absolute right-0 mt-2 w-44 rounded-2xl p-1.5 z-50">
              <Link
                href="/issues/new"
                className="flex items-center px-3 py-2 rounded-xl text-sm text-secondary hover:bg-gray-100 hover:text-foreground transition-colors duration-150"
                onClick={() => setShowCreateMenu(false)}
              >
                New Issue
              </Link>
              <Link
                href="/changes/new"
                className="flex items-center px-3 py-2 rounded-xl text-sm text-secondary hover:bg-gray-100 hover:text-foreground transition-colors duration-150"
                onClick={() => setShowCreateMenu(false)}
              >
                New Change
              </Link>
              <Link
                href="/requests/new"
                className="flex items-center px-3 py-2 rounded-xl text-sm text-secondary hover:bg-gray-100 hover:text-foreground transition-colors duration-150"
                onClick={() => setShowCreateMenu(false)}
              >
                New Request
              </Link>
            </div>
          )}
        </div>

        {/* Notifications */}
        <div ref={notifRef} className="relative">
          <button
            onClick={() => setShowNotifications(!showNotifications)}
            className="relative p-2 rounded-full text-gray-500 hover:text-gray-700 hover:bg-gray-100 transition-colors duration-150"
          >
            <Bell className="h-5 w-5" />
            <span className="absolute top-1.5 right-1.5 h-2 w-2 bg-red-500 rounded-full ring-2 ring-header" />
          </button>
          {showNotifications && (
            <div className="glass-strong animate-in absolute right-0 mt-2 w-80 rounded-3xl z-50 overflow-hidden">
              <div className="px-4 py-3 border-b border-border">
                <h3 className="text-sm font-semibold text-foreground">Notifications</h3>
              </div>
              <div className="max-h-80 overflow-y-auto">
                <div className="px-4 py-6 text-sm text-muted text-center">
                  No new notifications
                </div>
              </div>
              <div className="border-t border-border">
                <Link
                  href="/notifications"
                  className="block px-4 py-2.5 text-sm text-center text-primary hover:bg-primary-subtle transition-colors duration-150"
                  onClick={() => setShowNotifications(false)}
                >
                  View all notifications
                </Link>
              </div>
            </div>
          )}
        </div>

        {/* User avatar */}
        <div className="btn-gloss h-8 w-8 rounded-full bg-blue-600 flex items-center justify-center flex-shrink-0">
          <span className="text-xs font-semibold text-white">{initials}</span>
        </div>
      </div>
    </header>
  );
}
