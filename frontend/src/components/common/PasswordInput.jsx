import React, { useState } from 'react';
import { Eye, EyeOff } from 'lucide-react';

/**
 * A password field with a show/hide button (eye icon).
 * Takes every prop an <input> takes; `type` is managed here.
 * The button is type="button" so it never submits the form, and it is
 * vertically centred without a transform, so the pressed state stays put.
 */
export default function PasswordInput({ className = '', ...inputProps }) {
  const [visible, setVisible] = useState(false);
  const label = visible ? 'Hide password' : 'Show password';
  // make room for the button on the right, whatever padding the caller set
  const inputClass = `${className.replace(/(^|\s)pr-[\d.]+(?=\s|$)/g, ' ')} pr-12`.trim();

  return (
    <div className="relative">
      <input {...inputProps} type={visible ? 'text' : 'password'} className={inputClass} />
      <button
        type="button"
        onClick={() => setVisible((value) => !value)}
        aria-label={label}
        aria-pressed={visible}
        title={label}
        className="absolute inset-y-0 right-1 my-auto flex h-9 w-9 items-center justify-center rounded-md text-muted transition-colors hover:bg-paper-3 hover:text-ink"
      >
        {visible ? <EyeOff size={18} /> : <Eye size={18} />}
      </button>
    </div>
  );
}
