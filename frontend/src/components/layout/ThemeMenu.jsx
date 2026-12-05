import React, { useEffect, useRef, useState } from 'react';
import { Sun, Moon, Monitor, Check } from 'lucide-react';
import { useTheme, ACCENTS } from '../../context/ThemeContext';

// Top-bar appearance menu: light / dark / system, and the accent tone.
const MODE_OPTIONS = [
  { id: 'light', label: 'Light', Icon: Sun },
  { id: 'dark', label: 'Dark', Icon: Moon },
  { id: 'system', label: 'System', Icon: Monitor }
];

const centreOf = (element) => {
  const r = element.getBoundingClientRect();
  return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
};

export default function ThemeMenu({ compact = false }) {
  const { mode, theme, accent, setMode, setAccent } = useTheme();
  const [open, setOpen] = useState(false);
  const wrapper = useRef(null);
  const trigger = useRef(null);

  // close on outside click or Escape
  useEffect(() => {
    if (!open) return undefined;
    const onDown = (e) => {
      if (wrapper.current && !wrapper.current.contains(e.target)) setOpen(false);
    };
    const onKey = (e) => {
      if (e.key === 'Escape') {
        setOpen(false);
        trigger.current?.focus();
      }
    };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);

  return (
    <div className="relative" ref={wrapper}>
      <button
        ref={trigger}
        onClick={() => setOpen((v) => !v)}
        className="theme-trigger relative grid h-10 w-10 place-items-center rounded-xl text-muted transition-colors hover:bg-brand-500/10 hover:text-brand-500"
        aria-label="Appearance"
        aria-haspopup="true"
        aria-expanded={open}
        title="Appearance"
      >
        {/* both icons stay mounted; the theme turns one in and the other out */}
        <Sun size={20} className="theme-icon" data-show={theme === 'light'} aria-hidden="true" />
        <Moon size={20} className="theme-icon" data-show={theme === 'dark'} aria-hidden="true" />
      </button>

      {open && (
        <div
          role="dialog"
          aria-label="Appearance"
          className="pop-in card fixed inset-x-3 top-[4.5rem] z-50 p-4 shadow-pop sm:absolute sm:inset-x-auto sm:right-0 sm:top-12 sm:w-72"
        >
          <p className="label">Theme</p>
          <div className="mt-2 grid grid-cols-3 gap-1 rounded-lg bg-paper p-1" role="radiogroup" aria-label="Theme">
            {MODE_OPTIONS.map(({ id, label, Icon }) => {
              const active = mode === id;
              return (
                <button
                  key={id}
                  role="radio"
                  aria-checked={active}
                  onClick={(e) => setMode(id, centreOf(e.currentTarget))}
                  className={`flex flex-col items-center gap-1 rounded-md px-2 py-2 text-xs font-medium transition-all duration-short ease-out ${
                    active
                      ? 'bg-paper-2 text-ink shadow-card ring-1 ring-rule'
                      : 'text-muted hover:text-ink'
                  }`}
                >
                  <Icon size={16} className={active ? 'text-brand-500' : ''} />
                  {label}
                </button>
              );
            })}
          </div>

          <p className="label mt-4">Accent</p>
          <div className="mt-2 flex gap-2" role="radiogroup" aria-label="Accent colour">
            {ACCENTS.map((a) => {
              const active = accent === a.id;
              return (
                <button
                  key={a.id}
                  role="radio"
                  aria-checked={active}
                  aria-label={a.label}
                  title={a.label}
                  onClick={() => setAccent(a.id)}
                  className={`accent-swatch grid h-9 flex-1 place-items-center rounded-lg ring-offset-2 ring-offset-paper-2 transition-all duration-short ease-out ${
                    active ? 'ring-2 ring-ink/70' : 'hover:scale-[1.04]'
                  }`}
                  style={{ background: a.swatch }}
                >
                  {active && <Check size={16} className="text-paper-0" strokeWidth={3} />}
                </button>
              );
            })}
          </div>
          {!compact && (
            <p className="mt-3 text-[11px] leading-snug text-muted">
              Saved on this device. System follows your phone or computer setting.
            </p>
          )}
        </div>
      )}
    </div>
  );
}
