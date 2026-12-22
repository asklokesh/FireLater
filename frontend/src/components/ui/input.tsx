'use client';

import { forwardRef, useId, InputHTMLAttributes } from 'react';

interface InputProps extends InputHTMLAttributes<HTMLInputElement> {
  label?: string;
  error?: string;
}

export const Input = forwardRef<HTMLInputElement, InputProps>(
  ({ className = '', label, error, id, 'aria-describedby': describedBy, ...props }, ref) => {
    const generatedId = useId();
    const inputId = id || generatedId;
    const errorId = inputId + '-error';
    return (
      <div className="w-full">
        {label && (
          <label htmlFor={inputId} className="block text-sm font-medium text-secondary mb-1.5">
            {label}
          </label>
        )}
        <input
          ref={ref}
          id={inputId}
          aria-invalid={error ? true : undefined}
          aria-describedby={[describedBy, error && errorId].filter(Boolean).join(' ') || undefined}
          className={`
            w-full px-3 py-2 rounded-lg bg-surface text-foreground text-sm
            border shadow-sm
            placeholder:text-muted
            transition-colors duration-150
            focus:outline-none focus:ring-2
            disabled:bg-surface-hover disabled:cursor-not-allowed disabled:text-muted
            ${
              error
                ? 'border-error focus:border-error focus:ring-error/20'
                : 'border-border-strong focus:border-primary focus:ring-primary/20'
            }
            ${className}
          `}
          {...props}
        />
        {error && <p id={errorId} role="alert" className="mt-1.5 text-sm text-error">{error}</p>}
      </div>
    );
  }
);

Input.displayName = 'Input';
