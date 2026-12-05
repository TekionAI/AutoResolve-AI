import React from 'react';

// #62: a stat is its label and its figure. No stripe, dot or hover lift:
// the accent is kept for actions and live state.
export default function StatCard({
  title,
  value,
  colorClass = "text-ink"
}) {
  return (
    <div className={`card card-pad ${colorClass}`}>
      <p className="mb-2 text-sm font-medium text-muted">
        {title}
      </p>

      <h3 className="num text-3xl font-bold tracking-tight">
        {value}
      </h3>
    </div>
  );
}
