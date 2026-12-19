import { Filter, RotateCcw } from 'lucide-react';

export function FilterPanel({ filters = [], onReset, children }) {
  return (
    <div className="card p-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-navy-600">
          <Filter className="h-3.5 w-3.5 text-ice-500" />
          <span>Filters</span>
        </div>
        {onReset && (
          <button
            type="button"
            onClick={onReset}
            className="inline-flex items-center gap-1 text-xs font-medium text-navy-600 hover:text-navy-900"
          >
            <RotateCcw className="h-3.5 w-3.5" /> Reset
          </button>
        )}
      </div>
      <div className="mt-3 grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
        {filters.map((f) => (
          <div key={f.key}>
            <label htmlFor={`filter-${f.key}`} className="mb-1 block text-xs font-medium text-navy-600">
              {f.label}
            </label>
            <select
              id={`filter-${f.key}`}
              value={f.value}
              onChange={(e) => f.onChange(e.target.value)}
              className="input-field"
            >
              <option value="">All {f.label}</option>
              {f.options.map((opt) => {
                const val = typeof opt === 'string' ? opt : opt.value;
                const lbl = typeof opt === 'string' ? opt : opt.label;
                return (
                  <option key={val} value={val}>
                    {lbl}
                  </option>
                );
              })}
            </select>
          </div>
        ))}
        {children}
      </div>
    </div>
  );
}
