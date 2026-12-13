import React, { createContext, useCallback, useContext, useEffect, useState } from 'react';

// Light / dark / system theme and the accent tone. The choice is kept in
// localStorage; index.html applies it before the first paint (no flash).
// Everything else follows from data-theme / data-accent on <html>, which
// switch the tokens in tokens.css.

export const THEME_KEY = 'ar-theme';
export const ACCENTS = [
  { id: 'teal', label: 'Teal', swatch: 'oklch(73.5% 0.129 185)' },
  { id: 'blue', label: 'Blue', swatch: 'oklch(73.5% 0.135 250)' },
  { id: 'violet', label: 'Violet', swatch: 'oklch(73.5% 0.145 293)' }
];
const MODES = ['light', 'dark', 'system'];
// the browser UI colour (address bar on phones), the page colour of each theme
const META_COLOR = { dark: '#111827', light: '#F5F7FA' };

const ThemeContext = createContext(null);

const readSaved = () => {
  try {
    const saved = JSON.parse(localStorage.getItem(THEME_KEY) || '{}');
    return {
      mode: MODES.includes(saved.mode) ? saved.mode : 'dark',
      accent: ACCENTS.some((a) => a.id === saved.accent) ? saved.accent : 'teal'
    };
  } catch {
    return { mode: 'dark', accent: 'teal' };
  }
};

const systemPrefersLight = () =>
  typeof window !== 'undefined' && window.matchMedia?.('(prefers-color-scheme: light)').matches;

const resolve = (mode) => (mode === 'system' ? (systemPrefersLight() ? 'light' : 'dark') : mode);

const reducedMotion = () => window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;

// Writes the theme onto <html>. Kept outside React so a view transition can
// capture the "after" frame synchronously.
const applyToDocument = (mode, accent) => {
  const root = document.documentElement;
  const theme = resolve(mode);
  root.dataset.theme = theme;
  root.classList.toggle('dark', theme === 'dark');
  if (accent && accent !== 'teal') root.dataset.accent = accent;
  else delete root.dataset.accent;
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', META_COLOR[theme]);
  return theme;
};

// Smooth switch: a circular reveal from the click point where the browser
// supports view transitions, otherwise a short colour cross-fade.
const withTransition = (change, origin) => {
  if (reducedMotion()) {
    change();
    return;
  }
  if (document.startViewTransition && origin) {
    const { x, y } = origin;
    const radius = Math.hypot(Math.max(x, innerWidth - x), Math.max(y, innerHeight - y));
    const transition = document.startViewTransition(change);
    transition.ready
      .then(() => {
        document.documentElement.animate(
          { clipPath: [`circle(0px at ${x}px ${y}px)`, `circle(${radius}px at ${x}px ${y}px)`] },
          { duration: 520, easing: 'cubic-bezier(0.16, 1, 0.3, 1)', pseudoElement: '::view-transition-new(root)' }
        );
      })
      .catch(() => {});
    return;
  }
  const root = document.documentElement;
  root.classList.add('theme-fade');
  change();
  window.setTimeout(() => root.classList.remove('theme-fade'), 320);
};

export function ThemeProvider({ children }) {
  const [{ mode, accent }, setChoice] = useState(readSaved);
  const [theme, setTheme] = useState(() => resolve(readSaved().mode));

  const save = (next) => {
    try {
      localStorage.setItem(THEME_KEY, JSON.stringify(next));
    } catch {
      // storage unavailable: the choice lasts for this visit
    }
  };

  // follow the system setting while in "system" mode
  useEffect(() => {
    setTheme(applyToDocument(mode, accent));
    if (mode !== 'system' || !window.matchMedia) return undefined;
    const query = window.matchMedia('(prefers-color-scheme: light)');
    const onChange = () => withTransition(() => setTheme(applyToDocument('system', accent)));
    query.addEventListener?.('change', onChange);
    return () => query.removeEventListener?.('change', onChange);
  }, [mode, accent]);

  const setMode = useCallback(
    (nextMode, origin) => {
      if (!MODES.includes(nextMode)) return;
      withTransition(() => setTheme(applyToDocument(nextMode, accent)), origin);
      setChoice((current) => {
        const next = { ...current, mode: nextMode };
        save(next);
        return next;
      });
    },
    [accent]
  );

  const setAccent = useCallback(
    (nextAccent) => {
      if (!ACCENTS.some((a) => a.id === nextAccent)) return;
      withTransition(() => applyToDocument(mode, nextAccent));
      setChoice((current) => {
        const next = { ...current, accent: nextAccent };
        save(next);
        return next;
      });
    },
    [mode]
  );

  // one click: dark <-> light (from "system", go to the opposite of what shows)
  const toggle = useCallback(
    (origin) => setMode(theme === 'dark' ? 'light' : 'dark', origin),
    [setMode, theme]
  );

  return (
    <ThemeContext.Provider value={{ mode, theme, accent, setMode, setAccent, toggle }}>
      {children}
    </ThemeContext.Provider>
  );
}

export const useTheme = () => useContext(ThemeContext);
