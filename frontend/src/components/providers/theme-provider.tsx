'use client';

import { useTranslations } from 'next-intl';

import { createContext, useContext, useEffect, useCallback, ReactNode, useSyncExternalStore } from 'react';

type Theme = 'light' | 'dark' | 'system';

interface ThemeContextType {
  theme: Theme;
  resolvedTheme: 'light' | 'dark';
  setTheme: (theme: Theme) => void;
  toggleTheme: () => void;
}

const ThemeContext = createContext<ThemeContextType | undefined>(undefined);

interface ThemeProviderProps {
  children: ReactNode;
  defaultTheme?: Theme;
  storageKey?: string;
}

// Subscribe to system theme changes
const subscribeToSystemTheme = (callback: () => void) => {
  if (typeof window === 'undefined' || !window.matchMedia) return () => {};
  const mediaQuery = window.matchMedia('(prefers-color-scheme: dark)');
  mediaQuery.addEventListener('change', callback);
  return () => mediaQuery.removeEventListener('change', callback);
};

// Get current system theme
const getSystemThemeSnapshot = (): 'light' | 'dark' => {
  if (typeof window === 'undefined' || !window.matchMedia) return 'light';
  return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
};

const getSystemThemeServerSnapshot = (): 'light' | 'dark' => 'light';

const preferenceChange = 'firelater:theme-change';
const volatilePreference = new Map<string, Theme>();

function subscribePreference(callback: () => void) {
  window.addEventListener('storage', callback);
  window.addEventListener(preferenceChange, callback);
  return () => {
    window.removeEventListener('storage', callback);
    window.removeEventListener(preferenceChange, callback);
  };
}

export function ThemeProvider({
  children,
  defaultTheme = 'system',
  storageKey = 'firelater-theme',
}: ThemeProviderProps) {
  const readPreference = useCallback((): Theme => {
    let stored: string | null | undefined = volatilePreference.get(storageKey);
    if (stored === 'light' || stored === 'dark' || stored === 'system') return stored;
    try {
      stored = window.localStorage.getItem(storageKey);
    } catch {
      return defaultTheme;
    }
    return stored === 'light' || stored === 'dark' || stored === 'system' ? stored : defaultTheme;
  }, [defaultTheme, storageKey]);
  const theme = useSyncExternalStore(subscribePreference, readPreference, () => defaultTheme);
  const systemTheme = useSyncExternalStore(subscribeToSystemTheme, getSystemThemeSnapshot, getSystemThemeServerSnapshot);
  const resolvedTheme = theme === 'system' ? systemTheme : theme;
  useEffect(() => {
    document.documentElement.classList.toggle('dark', resolvedTheme === 'dark');
    document.documentElement.style.colorScheme = resolvedTheme;
  }, [resolvedTheme]);
  function setTheme(value: Theme) {
    try {
      window.localStorage.setItem(storageKey, value);
      volatilePreference.delete(storageKey);
    } catch {
      volatilePreference.set(storageKey, value);
    }
    window.dispatchEvent(new Event(preferenceChange));
  }
  const toggleTheme = () => setTheme(resolvedTheme === 'dark' ? 'light' : 'dark');

  return (
    
    <ThemeContext.Provider value={{ theme, resolvedTheme, setTheme, toggleTheme }}>
      {children}
    </ThemeContext.Provider>
  );
}

export function useTheme() {
  const context = useContext(ThemeContext);

  if (context === undefined) {
    throw new Error('useTheme must be used within a ThemeProvider');
  }

  return context;
}

// Theme toggle component
interface ThemeToggleProps {
  className?: string;
}

export function ThemeToggle({ className = '' }: ThemeToggleProps) {
  const t = useTranslations('providers.themeProvider');
  const { resolvedTheme, toggleTheme } = useTheme();

  return (
    
    <button
      onClick={toggleTheme}
      className={`p-2 rounded-md hover:bg-gray-100 dark:hover:bg-gray-800 transition-colors ${className}`}
      aria-label={t('switchToValueMode', { value: resolvedTheme === 'light' ? 'dark' : 'light' })}
    >
      {resolvedTheme === 'light' ? (
        
        <svg
          xmlns="http://www.w3.org/2000/svg"
          fill="none"
          viewBox="0 0 24 24"
          strokeWidth={1.5}
          stroke="currentColor"
          className="w-5 h-5"
        >
          <path
            strokeLinecap="round"
            strokeLinejoin="round"
            d="M21.752 15.002A9.718 9.718 0 0118 15.75c-5.385 0-9.75-4.365-9.75-9.75 0-1.33.266-2.597.748-3.752A9.753 9.753 0 003 11.25C3 16.635 7.365 21 12.75 21a9.753 9.753 0 009.002-5.998z"
          />
        </svg>
      ) : (
        
        <svg
          xmlns="http://www.w3.org/2000/svg"
          fill="none"
          viewBox="0 0 24 24"
          strokeWidth={1.5}
          stroke="currentColor"
          className="w-5 h-5"
        >
          <path
            strokeLinecap="round"
            strokeLinejoin="round"
            d="M12 3v2.25m6.364.386l-1.591 1.591M21 12h-2.25m-.386 6.364l-1.591-1.591M12 18.75V21m-4.773-4.227l-1.591 1.591M5.25 12H3m4.227-4.773L5.636 5.636M15.75 12a3.75 3.75 0 11-7.5 0 3.75 3.75 0 017.5 0z"
          />
        </svg>
      )}
    </button>
  );
}

// Theme selector component with all options
interface ThemeSelectorProps {
  className?: string;
}

export function ThemeSelector({ className = '' }: ThemeSelectorProps) {
  const t = useTranslations('providers.themeProvider');
  const { theme, setTheme } = useTheme();

  const themes: { value: Theme; label: string }[] = [
    { value: 'light', label: t('light') },
    { value: 'dark', label: t('dark') },
    { value: 'system', label: t('system') },
  ];

  return (
    
    <select
      aria-label={t('colorScheme')}
      value={theme}
      onChange={(e) => setTheme(e.target.value as Theme)}
      className={`px-3 py-2 border border-border rounded-md text-sm
        bg-surface text-foreground
        focus:outline-none focus:ring-2 focus:ring-blue-500 ${className}`}
    >
      {themes.map(({ value, label }) => (
        
        <option key={value} value={value}>
          {label}
        </option>
      ))}
    </select>
  );
}


// Standalone auth and layout components may be rendered outside the application shell.
export function AppearanceControl({ className = '' }: { className?: string }) {
  const t = useTranslations('providers.themeProvider');
  const context = useContext(ThemeContext);
  if (!context) return null;
  return  <label className={`appearance-control ${className}`} title={t('colorScheme')} data-label={t('appearance')}>
    <svg aria-hidden="true" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7">
      <circle cx="12" cy="12" r="8.5" /><path d="M12 3.5a8.5 8.5 0 0 1 0 17z" fill="currentColor" />
    </svg>
    <ThemeSelector />
  </label>;
}
