import React, { useMemo, useState } from 'react';
import { ArrowDown, ArrowUp, ChevronLeft, ChevronRight } from 'lucide-react';
import { useI18n } from '../../i18n';
import { Button } from './Button';
import { DataTableContainer, EmptyState } from './DataTable';

export interface PaginatedColumn<T> {
  key: string;
  header: string;
  align?: 'left' | 'right' | 'center';
  sortValue?: (row: T) => string | number;
  render: (row: T) => React.ReactNode;
  headerClassName?: string;
  cellClassName?: string;
}

export interface PaginatedDataTableProps<T> {
  caption: string;
  title?: string;
  subtitle?: string;
  toolbar?: React.ReactNode;
  rows: readonly T[];
  columns: Array<PaginatedColumn<T>>;
  getRowKey: (row: T, index: number) => string;
  onRowClick?: (row: T) => void;
  defaultPageSize?: number;
  pageSizeOptions?: number[];
  emptyTitle?: string;
  emptyDescription?: string;
  loading?: boolean;
  className?: string;
}

export function PaginatedDataTable<T>({
  caption,
  title,
  subtitle,
  toolbar,
  rows,
  columns,
  getRowKey,
  onRowClick,
  defaultPageSize = 10,
  pageSizeOptions = [10, 25, 50, 100],
  emptyTitle,
  emptyDescription,
  loading = false,
  className = '',
}: PaginatedDataTableProps<T>) {
  const { t } = useI18n();
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(defaultPageSize);
  const [sortKey, setSortKey] = useState<string | null>(null);
  const [sortDir, setSortDir] = useState<'asc' | 'desc'>('asc');

  // Pure derived display slice — never mutates original rows or export sequence
  const displayRows = useMemo(() => {
    if (!sortKey) return rows;
    const col = columns.find((c) => c.key === sortKey);
    if (!col?.sortValue) return rows;
    const copy = [...rows];
    copy.sort((a, b) => {
      const va = col.sortValue!(a);
      const vb = col.sortValue!(b);
      if (typeof va === 'number' && typeof vb === 'number') {
        return sortDir === 'asc' ? va - vb : vb - va;
      }
      const sa = String(va);
      const sb = String(vb);
      return sortDir === 'asc' ? sa.localeCompare(sb) : sb.localeCompare(sa);
    });
    return copy;
  }, [rows, columns, sortKey, sortDir]);

  const totalPages = Math.max(1, Math.ceil(displayRows.length / pageSize));
  const safePage = Math.min(page, totalPages);
  const startIdx = (safePage - 1) * pageSize;
  const endIdx = Math.min(startIdx + pageSize, displayRows.length);
  const pagedRows = useMemo(
    () => displayRows.slice(startIdx, endIdx),
    [displayRows, startIdx, endIdx]
  );

  const toggleSort = (col: PaginatedColumn<T>) => {
    if (!col.sortValue) return;
    if (sortKey === col.key) {
      setSortDir((d) => (d === 'asc' ? 'desc' : 'asc'));
    } else {
      setSortKey(col.key);
      setSortDir('asc');
    }
    setPage(1);
  };

  const footer =
    displayRows.length > 0 ? (
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-3 text-xs text-slate-600">
          <span className="font-mono tabular-nums">
            {t('common.showingRows', {
              start: startIdx + 1,
              end: endIdx,
              total: displayRows.length,
            })}
          </span>
          <label className="inline-flex items-center gap-1.5">
            <span>{t('common.rowsPerPage')}</span>
            <select
              aria-label={t('common.rowsPerPage')}
              value={pageSize}
              onChange={(e) => {
                setPageSize(Number(e.target.value));
                setPage(1);
              }}
              className="min-h-[36px] rounded border border-slate-300 bg-white px-2 py-1 text-xs font-mono tabular-nums text-slate-800"
            >
              {pageSizeOptions.map((opt) => (
                <option key={opt} value={opt}>
                  {opt}
                </option>
              ))}
            </select>
          </label>
        </div>

        <div className="flex items-center gap-2">
          <Button
            variant="outline"
            size="sm"
            disabled={safePage <= 1}
            icon={<ChevronLeft className="h-3.5 w-3.5" />}
            onClick={() => setPage((p) => Math.max(1, p - 1))}
          >
            {t('common.previous')}
          </Button>
          <span className="font-mono text-xs font-semibold tabular-nums text-slate-700 px-1">
            {t('common.pageOf', { page: safePage, totalPages })}
          </span>
          <Button
            variant="outline"
            size="sm"
            disabled={safePage >= totalPages}
            iconRight={<ChevronRight className="h-3.5 w-3.5" />}
            onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
          >
            {t('common.next')}
          </Button>
        </div>
      </div>
    ) : undefined;

  return (
    <DataTableContainer
      title={title}
      subtitle={subtitle}
      toolbar={toolbar}
      footer={footer}
      className={className}
    >
      {loading ? (
        <div className="p-6 text-xs text-slate-600" aria-busy="true" aria-live="polite">
          {t('common.loading')}
        </div>
      ) : pagedRows.length === 0 ? (
        <div className="p-6">
          <EmptyState
            title={emptyTitle || t('common.emptyTitle')}
            description={emptyDescription}
          />
        </div>
      ) : (
        <table className="w-full text-left text-xs">
          <caption className="sr-only">{caption}</caption>
          <thead className="border-b border-slate-200 bg-slate-50 text-slate-700">
            <tr>
              {columns.map((col) => {
                const alignCls =
                  col.align === 'right'
                    ? 'text-right'
                    : col.align === 'center'
                      ? 'text-center'
                      : 'text-left';
                const isSorted = sortKey === col.key;
                return (
                  <th
                    key={col.key}
                    scope="col"
                    aria-sort={
                      col.sortValue
                        ? isSorted
                          ? sortDir === 'asc'
                            ? 'ascending'
                            : 'descending'
                          : 'none'
                        : undefined
                    }
                    className={`px-4 py-2.5 font-semibold whitespace-nowrap ${alignCls} ${col.headerClassName || ''}`}
                  >
                    {col.sortValue ? (
                      <button
                        type="button"
                        onClick={() => toggleSort(col)}
                        className="inline-flex items-center gap-1 hover:text-[#0F2942] cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#0F2942] rounded"
                      >
                        <span>{col.header}</span>
                        {isSorted &&
                          (sortDir === 'asc' ? (
                            <ArrowUp className="h-3 w-3" aria-hidden="true" />
                          ) : (
                            <ArrowDown className="h-3 w-3" aria-hidden="true" />
                          ))}
                      </button>
                    ) : (
                      col.header
                    )}
                  </th>
                );
              })}
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {pagedRows.map((row, idx) => (
              <tr
                key={getRowKey(row, startIdx + idx)}
                onClick={onRowClick ? () => onRowClick(row) : undefined}
                tabIndex={onRowClick ? 0 : undefined}
                onKeyDown={
                  onRowClick
                    ? (e) => {
                        if (e.key === 'Enter' || e.key === ' ') {
                          e.preventDefault();
                          onRowClick(row);
                        }
                      }
                    : undefined
                }
                className={onRowClick ? 'cursor-pointer hover:bg-slate-50 focus-visible:bg-slate-50' : ''}
              >
                {columns.map((col) => {
                  const alignCls =
                    col.align === 'right'
                      ? 'text-right'
                      : col.align === 'center'
                        ? 'text-center'
                        : 'text-left';
                  return (
                    <td
                      key={col.key}
                      className={`px-4 py-2.5 ${alignCls} ${col.cellClassName || ''}`}
                    >
                      {col.render(row)}
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </DataTableContainer>
  );
}
