import { EmptyState } from './States.jsx';

export function DataTable({ columns, data = [], keyField = 'id', emptyTitle = 'No records found', emptyDescription }) {
  if (!data || data.length === 0) {
    return <EmptyState title={emptyTitle} description={emptyDescription} />;
  }

  return (
    <div className="card overflow-hidden">
      <div className="overflow-x-auto">
        <table className="min-w-full divide-y divide-navy-100 text-left text-sm">
          <thead className="bg-navy-50/70 text-xs font-semibold uppercase tracking-wider text-navy-600">
            <tr>
              {columns.map((col) => (
                <th key={col.key} scope="col" className={`px-4 py-3 ${col.className || ''}`}>
                  {col.label}
                </th>
              ))}
            </tr>
          </thead>
          <tbody className="divide-y divide-navy-100 bg-white">
            {data.map((row, idx) => (
              <tr key={row[keyField] || idx} className="transition hover:bg-ice-50/40">
                {columns.map((col) => (
                  <td key={col.key} className={`whitespace-nowrap px-4 py-3 text-navy-800 ${col.cellClassName || ''}`}>
                    {col.render ? col.render(row) : row[col.key]}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
