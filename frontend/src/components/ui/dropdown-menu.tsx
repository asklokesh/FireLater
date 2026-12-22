'use client';

import { cloneElement, createContext, isValidElement, useContext, useId, useState, useRef, useEffect, type AriaAttributes } from 'react';
import { createPortal } from 'react-dom';

interface DropdownMenuProps {
  trigger: React.ReactNode;
  children: React.ReactNode;
  align?: 'left' | 'right';
}

const CloseMenu = createContext<(() => void) | undefined>(undefined);

export function DropdownMenu({ trigger, children, align = 'right' }: DropdownMenuProps) {
  const [isOpen, setIsOpen] = useState(false);
  const [position, setPosition] = useState({ top: 0, left: 0 });
  const menuId = useId();
  const triggerRef = useRef<HTMLDivElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    function handleClickOutside(event: MouseEvent) {
      if (
        menuRef.current &&
        !menuRef.current.contains(event.target as Node) &&
        triggerRef.current &&
        !triggerRef.current.contains(event.target as Node)
      ) {
        setIsOpen(false);
      }
    }

    function handleEscape(event: KeyboardEvent) {
      if (event.key === 'Escape') {
        setIsOpen(false);
        triggerRef.current?.querySelector<HTMLElement>('button,[tabindex]')?.focus();
      }
    }

    if (isOpen) {
      document.addEventListener('mousedown', handleClickOutside);
      document.addEventListener('keydown', handleEscape);
    }

    return () => {
      document.removeEventListener('mousedown', handleClickOutside);
      document.removeEventListener('keydown', handleEscape);
    };
  }, [isOpen]);

  useEffect(() => {
    if (!isOpen) return;
    menuRef.current?.querySelector<HTMLElement>('[role="menuitem"]:not(:disabled)')?.focus();
    const close = () => setIsOpen(false);
    window.addEventListener('resize', close);
    return () => window.removeEventListener('resize', close);
  }, [isOpen]);

  function toggle() {
    const rect = triggerRef.current?.getBoundingClientRect();
    if (!isOpen && rect) {
      const left = align === 'right' ? rect.right - 192 : rect.left;
      setPosition({ top: rect.bottom + 6, left: Math.max(4, Math.min(left, window.innerWidth - 196)) });
    }
    setIsOpen(!isOpen);
  }

  const triggerProps: AriaAttributes = {
    'aria-haspopup': 'menu', 'aria-expanded': isOpen, 'aria-controls': isOpen ? menuId : undefined,
  };

  return (
    <>
      <div
        ref={triggerRef}
        onClick={(e) => {
          e.stopPropagation();
          toggle();
        }}
      >
        {isValidElement<AriaAttributes>(trigger) ? cloneElement(trigger, triggerProps) : <button type="button" {...triggerProps}>{trigger}</button>}
      </div>
      {isOpen &&
        typeof window !== 'undefined' &&
        createPortal(
          <div
            ref={menuRef}
            id={menuId}
            role="menu"
            aria-orientation="vertical"
            onKeyDown={event => {
              if (event.key === 'Tab') { setIsOpen(false); return; }
              const items = Array.from(event.currentTarget.querySelectorAll<HTMLElement>('[role="menuitem"]:not(:disabled)'));
              if (!items.length) return;
              const index = items.indexOf(document.activeElement as HTMLElement);
              const next = { ArrowDown: (index + 1) % items.length, ArrowUp: (index + items.length - 1) % items.length,
                Home: 0, End: items.length - 1 }[event.key];
              if (next !== undefined) {
                event.preventDefault();
                items[next].focus();
              }
            }}
            className="fixed z-50 w-48 bg-surface rounded-xl shadow-lg border border-border py-1 focus:outline-none"
            style={{ top: position.top, left: position.left }}
          >
            <CloseMenu.Provider value={() => {
              setIsOpen(false);
              triggerRef.current?.querySelector<HTMLElement>('button,[tabindex]')?.focus();
            }}>{children}</CloseMenu.Provider>
          </div>,
          document.body
        )}
    </>
  );
}

interface DropdownMenuItemProps {
  onClick?: () => void;
  disabled?: boolean;
  variant?: 'default' | 'danger';
  children: React.ReactNode;
}

export function DropdownMenuItem({
  onClick,
  disabled = false,
  variant = 'default',
  children,
}: DropdownMenuItemProps) {
  const closeMenu = useContext(CloseMenu);
  const variantClasses = {
    default: 'text-secondary hover:bg-surface-hover hover:text-foreground',
    danger: 'text-error hover:bg-error-subtle',
  };

  return (
    <button type="button"
      className={`flex items-center w-full px-3 py-2 text-sm transition-colors duration-150 ${variantClasses[variant]} ${disabled ? 'opacity-50 cursor-not-allowed' : 'cursor-pointer'}`}
      onClick={(e) => {
        e.stopPropagation();
        if (!disabled) {
          onClick?.();
          closeMenu?.();
        }
      }}
      disabled={disabled}
      role="menuitem"
    >
      {children}
    </button>
  );
}

export function DropdownMenuDivider() {
  return <div role="separator" className="border-t border-border my-1" />;
}
