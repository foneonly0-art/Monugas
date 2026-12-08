import React from 'react';

export interface FormFieldProps {
  label: string;
  htmlFor?: string;
  required?: boolean;
  helperText?: string;
  error?: string;
  className?: string;
  children: React.ReactNode;
}

export const FormField: React.FC<FormFieldProps> = ({
  label,
  htmlFor,
  required = false,
  helperText,
  error,
  className = '',
  children,
}) => (
  <div className={`flex flex-col gap-1 ${className}`}>
    <label htmlFor={htmlFor} className="text-xs font-semibold text-slate-700">
      {label}
      {required && (
        <span className="ml-0.5 text-red-600" aria-hidden="true">
          *
        </span>
      )}
    </label>
    {children}
    {error ? (
      <p className="text-[11px] font-medium text-red-700" role="alert">
        {error}
      </p>
    ) : helperText ? (
      <p className="text-[11px] text-slate-500">{helperText}</p>
    ) : null}
  </div>
);

const BASE_CONTROL_CLS =
  'w-full rounded-lg border bg-white px-3 py-2 text-xs sm:text-sm text-slate-900 placeholder:text-slate-400 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#0F2942] focus-visible:border-[#0F2942] disabled:bg-slate-100 disabled:text-slate-500 disabled:cursor-not-allowed read-only:bg-slate-50 read-only:text-slate-700';

export interface StandardInputProps extends React.InputHTMLAttributes<HTMLInputElement> {
  hasError?: boolean;
}

export const StandardInput = React.forwardRef<HTMLInputElement, StandardInputProps>(
  ({ hasError = false, className = '', ...rest }, ref) => (
    <input
      ref={ref}
      aria-invalid={hasError || undefined}
      className={`min-h-[40px] ${BASE_CONTROL_CLS} ${
        hasError ? 'border-red-500 focus-visible:ring-red-600' : 'border-slate-300'
      } ${className}`}
      {...rest}
    />
  )
);
StandardInput.displayName = 'StandardInput';

export interface StandardSelectProps extends React.SelectHTMLAttributes<HTMLSelectElement> {
  hasError?: boolean;
}

export const StandardSelect = React.forwardRef<HTMLSelectElement, StandardSelectProps>(
  ({ hasError = false, className = '', children, ...rest }, ref) => (
    <select
      ref={ref}
      aria-invalid={hasError || undefined}
      className={`min-h-[40px] ${BASE_CONTROL_CLS} ${
        hasError ? 'border-red-500 focus-visible:ring-red-600' : 'border-slate-300'
      } ${className}`}
      {...rest}
    >
      {children}
    </select>
  )
);
StandardSelect.displayName = 'StandardSelect';

export interface StandardTextareaProps extends React.TextareaHTMLAttributes<HTMLTextAreaElement> {
  hasError?: boolean;
}

export const StandardTextarea = React.forwardRef<HTMLTextAreaElement, StandardTextareaProps>(
  ({ hasError = false, className = '', rows = 3, ...rest }, ref) => (
    <textarea
      ref={ref}
      rows={rows}
      aria-invalid={hasError || undefined}
      className={`${BASE_CONTROL_CLS} ${
        hasError ? 'border-red-500 focus-visible:ring-red-600' : 'border-slate-300'
      } ${className}`}
      {...rest}
    />
  )
);
StandardTextarea.displayName = 'StandardTextarea';

export interface FormSectionProps {
  title: string;
  description?: string;
  children: React.ReactNode;
  className?: string;
}

export const FormSection: React.FC<FormSectionProps> = ({
  title,
  description,
  children,
  className = '',
}) => (
  <fieldset className={`rounded-xl border border-slate-200 bg-slate-50/50 p-4 ${className}`}>
    <legend className="px-1.5 text-xs font-bold uppercase tracking-wider text-[#0F2942]">
      {title}
    </legend>
    {description && <p className="mb-3 text-xs text-slate-600">{description}</p>}
    <div className="space-y-3">{children}</div>
  </fieldset>
);
