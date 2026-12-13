
import React from 'react';

export default function StatusBadge({ status }) {
  const getStyles = () => {
    const s = status?.toLowerCase() || '';

    if (
      s.includes('block') ||
      s.includes('shortage') ||
      s.includes('reject') ||
      s.includes('fail')
    ) {
      return {
        badge: 'bg-error/10 text-error border-error/20',
        dot: 'bg-error'
      };
    }

    if (s.includes('progress') || s.includes('active')) {
      return {
        badge: 'bg-brand-500/10 text-brand-500 border-brand-500/20',
        dot: 'bg-brand-500'
      };
    }

    if (
      s.includes('complete') ||
      s.includes('approve') ||
      s.includes('success')
    ) {
      return {
        badge: 'bg-success/10 text-success border-success/20',
        dot: 'bg-success'
      };
    }

    if (
      s.includes('wait') ||
      s.includes('pend') ||
      s.includes('hold')
    ) {
      return {
        badge: 'bg-warning/10 text-warning border-warning/20',
        dot: 'bg-warning'
      };
    }

    return {
      badge: 'bg-muted/10 text-ink-2 border-muted/20',
      dot: 'bg-muted'
    };
  };

  const styles = getStyles();

  return (
    <span
      className={`inline-flex items-center gap-2 px-2.5 py-1 rounded-full text-xs font-semibold border whitespace-nowrap ${styles.badge}`}
    >
      {status || 'Unknown'}
    </span>
  );
}
