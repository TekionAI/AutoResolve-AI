
import React from 'react';
import Loading from './Loading';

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

  return (
    <div className="card overflow-x-auto">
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
                  {col.render ? col.render(row) : row[col.accessor]}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
