import React from 'react';
import { Loader2 } from 'lucide-react';

export type ButtonVariant = 'primary' | 'secondary' | 'outline' | 'ghost' | 'destructive';
export type ButtonSize = 'sm' | 'md' | 'lg';

export interface ButtonProps extends React.ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: ButtonVariant;
  size?: ButtonSize;
  loading?: boolean;
  icon?: React.ReactNode;
  iconRight?: React.ReactNode;
}

const VARIANT_CLASSES: Record<ButtonVariant, string> = {
  primary:
    'bg-[#0F2942] text-white border border-[#0F2942] hover:bg-[#163A5C] active:bg-[#0B1E30] disabled:bg-slate-200 disabled:border-slate-200 disabled:text-slate-500',
  secondary:
    'bg-[#15803D] text-white border border-[#15803D] hover:bg-[#166534] active:bg-[#14532D] disabled:bg-slate-200 disabled:border-slate-200 disabled:text-slate-500',
  outline:
    'bg-white text-slate-700 border border-slate-300 hover:bg-slate-50 hover:text-[#0F2942] hover:border-slate-400 active:bg-slate-100 disabled:bg-slate-50 disabled:text-slate-400 disabled:border-slate-200',
  ghost:
    'bg-transparent text-slate-700 border border-transparent hover:bg-slate-100 hover:text-[#0F2942] active:bg-slate-200/70 disabled:text-slate-400',
  destructive:
    'bg-red-700 text-white border border-red-700 hover:bg-red-800 active:bg-red-900 disabled:bg-red-200 disabled:border-red-200 disabled:text-white',
};

const SIZE_CLASSES: Record<ButtonSize, string> = {
  sm: 'min-h-[44px] sm:min-h-[36px] px-3 py-1.5 text-xs gap-1.5',
  md: 'min-h-[44px] sm:min-h-[40px] px-4 py-2 text-xs sm:text-sm gap-2',
  lg: 'min-h-[44px] px-5 py-2.5 text-sm gap-2',
};

export const Button = React.forwardRef<HTMLButtonElement, ButtonProps>(
  (
    {
      variant = 'primary',
      size = 'md',
      loading = false,
      icon,
      iconRight,
      className = '',
      disabled,
      type = 'button',
      children,
      ...rest
    },
    ref
  ) => {
    const isDisabled = disabled || loading;
    return (
      <button
        ref={ref}
        type={type}
        disabled={isDisabled}
        className={`inline-flex items-center justify-center rounded-lg font-semibold whitespace-nowrap shrink-0 cursor-pointer disabled:cursor-not-allowed focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#0F2942] ${VARIANT_CLASSES[variant]} ${SIZE_CLASSES[size]} ${className}`}
        {...rest}
      >
        {loading ? (
          <Loader2 className="h-3.5 w-3.5 animate-spin shrink-0" aria-hidden="true" />
        ) : (
          icon && <span className="inline-flex shrink-0 items-center" aria-hidden="true">{icon}</span>
        )}
        {children}
        {!loading && iconRight && (
          <span className="inline-flex shrink-0 items-center" aria-hidden="true">{iconRight}</span>
        )}
      </button>
    );
  }
);
Button.displayName = 'Button';

export interface IconButtonProps extends React.ButtonHTMLAttributes<HTMLButtonElement> {
  'aria-label': string;
  variant?: 'outline' | 'ghost' | 'primary';
  size?: 'sm' | 'md';
  children: React.ReactNode;
}

export const IconButton = React.forwardRef<HTMLButtonElement, IconButtonProps>(
  ({ variant = 'ghost', size = 'md', className = '', type = 'button', children, ...rest }, ref) => {
    const baseVariant =
      variant === 'primary'
        ? 'bg-[#0F2942] text-white border border-[#0F2942] hover:bg-[#163A5C]'
        : variant === 'outline'
          ? 'bg-white text-slate-700 border border-slate-300 hover:bg-slate-50 hover:text-[#0F2942]'
          : 'bg-transparent text-slate-600 border border-transparent hover:bg-slate-100 hover:text-[#0F2942]';
    const dim = size === 'sm' ? 'h-9 w-9' : 'h-10 w-10';
    return (
      <button
        ref={ref}
        type={type}
        className={`inline-flex items-center justify-center rounded-lg shrink-0 cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#0F2942] ${baseVariant} ${dim} ${className}`}
        {...rest}
      >
        {children}
      </button>
    );
  }
);
IconButton.displayName = 'IconButton';
