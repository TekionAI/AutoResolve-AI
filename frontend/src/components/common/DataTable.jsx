import React from 'react';
import Loading from './Loading';

// Mobile: below the md breakpoint each row becomes a card (first column as
// its title, the rest as label / value pairs, actions along the bottom), so
// nothing hides off the right edge of a phone. md and up: the usual table.
const isActionColumn = (col) => /^(actions?|)$/i.test(String(col.header || '').trim());

export default function DataTable({
  columns,
  data,
  loading,
  emptyMessage = "No data found."
}) {
  if (loading) return <Loading />;

  if (!data || data.length === 0) {
    return (
      <div className="card text-center py-12 text-muted">
        <p className="text-sm">{emptyMessage}</p>
      </div>
    );
  }

  const cell = (col, row) => (col.render ? col.render(row) : row[col.accessor]);
  const [titleCol, ...restCols] = columns;
  const detailCols = restCols.filter((col) => !isActionColumn(col));
  const actionCols = restCols.filter(isActionColumn);

  return (
    <>
      {/* phones */}
      <ul className="space-y-3 md:hidden">
        {data.map((row, i) => (
          <li key={row._id || row.id || i} className="card p-4">
            <div className="min-w-0 text-base font-semibold text-ink">{cell(titleCol, row)}</div>
            {detailCols.length > 0 && (
              <dl className="mt-3 space-y-2 text-sm">
                {detailCols.map((col, j) => (
                  <div key={j} className="flex items-start justify-between gap-4">
                    <dt className="shrink-0 text-xs text-muted">{col.header}</dt>
                    <dd className="min-w-0 break-words text-right text-ink">{cell(col, row)}</dd>
                  </div>
                ))}
              </dl>
            )}
            {actionCols.length > 0 && (
              <div className="mt-3 flex flex-wrap gap-2 border-t border-dark-700 pt-3">
                {actionCols.map((col, j) => (
                  <div key={j} className="min-w-0">{cell(col, row)}</div>
                ))}
              </div>
            )}
          </li>
        ))}
      </ul>

      {/* tablets and up */}
      <div className="card hidden overflow-x-auto md:block">
        <table className="w-full text-sm text-left">
          <thead className="text-[11px] text-muted border-b border-dark-700 bg-dark-900/70">
            <tr>
              {columns.map((col, i) => (
                <th
                  key={i}
                  className="px-6 py-4 font-semibold whitespace-nowrap"
                >
                  {col.header}
                </th>
              ))}
            </tr>
          </thead>

          <tbody className="divide-y divide-ink/5">
            {data.map((row, i) => (
              <tr
                key={row._id || row.id || i}
                className="hover:bg-ink/[0.03] transition-colors duration-150"
              >
                {columns.map((col, j) => (
                  <td
                    key={j}
                    className="px-6 py-4 whitespace-nowrap text-ink"
                  >
                    {cell(col, row)}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  );
}
