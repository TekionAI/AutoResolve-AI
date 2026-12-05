/** @type {import('tailwindcss').Config} */
// #62: every colour and font is a token from src/tokens.css (Hallmark restyle).
// Utilities read the tokens, so `bg-brand-500/10` still works: the alpha is mixed in.
const token = (name) => `color-mix(in oklab, var(--color-${name}) calc(<alpha-value> * 100%), transparent)`;

export default {
  content: ['./index.html', './src/**/*.{js,ts,jsx,tsx}'],
  theme: {
    extend: {
      colors: {
        // the AutoResolve teal; #00C3B4 is brand-500
        brand: {
          50: token('accent-pale'), 100: token('accent-pale'), 200: token('accent-pale'),
          300: token('accent-soft'), 400: token('accent-hover'), 500: token('accent'),
          600: token('accent-strong'), 700: token('accent-strong'), 800: token('accent-strong'),
          900: token('accent-deep'), 950: token('accent-ink'), ink: token('accent-ink'),
        },
        // surfaces, darkest to lightest
        dark: {
          950: token('paper-0'), 900: token('paper'), 800: token('paper-2'),
          700: token('paper-3'), 600: token('rule-2'), 500: token('muted-2'),
        },
        'paper-0': token('paper-0'), paper: token('paper'), 'paper-2': token('paper-2'), 'paper-3': token('paper-3'),
        ink: token('ink'), 'ink-2': token('ink-2'), muted: token('muted'), 'muted-2': token('muted-2'),
        rule: token('rule'), 'rule-2': token('rule-2'),
        accent: token('accent'), 'accent-ink': token('accent-ink'), focus: token('focus'),
        // status colours mean something: never decoration
        success: token('success'), warning: token('warning'), error: token('error'),
        // text on a solid success / error / warning fill (dark in dark mode, white in light)
        'on-solid': token('on-solid'),
        chart: { 1: token('chart-1'), 2: token('chart-2'), 3: token('chart-3'), 4: token('chart-4'), 5: token('chart-5') },
      },
      fontFamily: {
        sans: ['var(--font-body)'],
        display: ['var(--font-display)'],
      },
      borderRadius: { card: 'var(--radius-card)' },
      boxShadow: { card: 'var(--shadow-card)', pop: 'var(--shadow-pop)' },
      transitionDuration: { micro: 'var(--dur-micro)', short: 'var(--dur-short)' },
      transitionTimingFunction: { out: 'var(--ease-out)' },
    },
  },
  plugins: [],
};
