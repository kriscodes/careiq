'use client';

import type { ReactNode } from 'react';
import type { Values } from '../workspace-model';

type FieldProps = {
  name: string;
  label: string;
  values: Values;
  set: (name: string, value: string) => void;
  type?: string;
  required?: boolean;
  children?: ReactNode;
  hint?: string;
};

export function Field({
  name,
  label,
  values,
  set,
  type = 'text',
  required = false,
  children,
  hint,
}: FieldProps) {
  return (
    <label className="wf-field">
      <span>
        {label}
        {required ? ' *' : ''}
      </span>
      {children ? (
        <select
          aria-label={label}
          required={required}
          name={name}
          value={values[name] ?? ''}
          onChange={(e) => set(name, e.target.value)}
        >
          {children}
        </select>
      ) : type === 'textarea' ? (
        <textarea
          aria-label={label}
          name={name}
          value={values[name] ?? ''}
          onChange={(e) => set(name, e.target.value)}
          required={required}
        />
      ) : (
        <input
          aria-label={label}
          name={name}
          type={type}
          value={values[name] ?? ''}
          onChange={(e) => set(name, e.target.value)}
          required={required}
          maxLength={type === 'text' ? 300 : undefined}
        />
      )}
      {hint && <small>{hint}</small>}
    </label>
  );
}
