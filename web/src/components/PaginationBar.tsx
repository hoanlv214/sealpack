import type { ReactNode } from "react";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { soundEngine } from "../services/sound";
import { cn } from "../utils/cn";

export function buildPageWindow(page: number, totalPages: number): Array<number | "ellipsis"> {
  if (totalPages <= 0) return [];
  if (totalPages <= 7) {
    return Array.from({ length: totalPages }, (_, i) => i + 1);
  }

  const safePage = Math.min(Math.max(1, page), totalPages);
  if (safePage <= 3) {
    return [1, 2, 3, 4, "ellipsis", totalPages];
  }
  if (safePage >= totalPages - 2) {
    return [1, "ellipsis", totalPages - 3, totalPages - 2, totalPages - 1, totalPages];
  }
  return [1, "ellipsis", safePage - 1, safePage, safePage + 1, "ellipsis", totalPages];
}

export interface PaginationBarProps {
  page: number;
  pageSize: number;
  total: number;
  totalPages: number;
  hasNext?: boolean;
  hasPrev?: boolean;
  loading?: boolean;
  itemLabel?: string;
  pageSizeOptions?: number[];
  variant?: "default" | "compact";
  testIdPrefix?: string;
  onPageChange: (nextPage: number) => void;
  onPageSizeChange?: (nextPageSize: number) => void;
  extraAction?: ReactNode;
  className?: string;
}

export function PaginationBar({
  page,
  pageSize,
  total,
  totalPages,
  hasNext,
  hasPrev,
  loading = false,
  itemLabel = "items",
  pageSizeOptions,
  variant = "default",
  testIdPrefix,
  onPageChange,
  onPageSizeChange,
  extraAction,
  className,
}: PaginationBarProps) {
  const minOption =
    pageSizeOptions && pageSizeOptions.length > 0 ? Math.min(...pageSizeOptions) : undefined;
  const shouldHide =
    total === 0 || (totalPages <= 1 && (minOption === undefined || total <= minOption) && !extraAction);
  if (shouldHide) {
    return null;
  }

  const safePage = Math.max(1, page);
  const safeTotalPages = Math.max(1, totalPages);
  const canPrev = hasPrev ?? safePage > 1;
  const canNext = hasNext ?? safePage < safeTotalPages;
  const start = Math.min((safePage - 1) * pageSize + 1, total);
  const end = Math.min(safePage * pageSize, total);
  const windowItems = buildPageWindow(safePage, safeTotalPages);

  const goPage = (target: number) => {
    if (loading || target === safePage || target < 1 || target > safeTotalPages) return;
    soundEngine.playClick();
    onPageChange(target);
  };

  return (
    <nav
      aria-label={`${itemLabel} pagination`}
      data-testid={testIdPrefix}
      className={cn("ax-pagination", variant === "compact" && "is-compact", className)}
    >
      <div className="ax-pagination-left">
        <span className="ax-pagination-summary mono" data-testid={testIdPrefix ? `${testIdPrefix}-summary` : undefined}>
          {variant === "compact"
            ? `${start}–${end} / ${total} ${itemLabel}`
            : `Showing ${start}–${end} of ${total} ${itemLabel}`}
        </span>
        {extraAction}
      </div>

      <div className="ax-pagination-controls">
        {variant === "default" && pageSizeOptions && pageSizeOptions.length > 1 && onPageSizeChange ? (
          <select
            aria-label={`${itemLabel} per page`}
            data-testid={testIdPrefix ? `${testIdPrefix}-size` : undefined}
            value={pageSize}
            disabled={loading}
            onChange={(e) => {
              soundEngine.playClick();
              onPageSizeChange(Number(e.target.value));
            }}
            className="ax-page-select mono"
          >
            {pageSizeOptions.map((opt) => (
              <option key={opt} value={opt}>
                {opt} / page
              </option>
            ))}
          </select>
        ) : null}

        <button
          type="button"
          data-testid={testIdPrefix ? `${testIdPrefix}-prev` : undefined}
          disabled={loading || !canPrev}
          onClick={() => goPage(safePage - 1)}
          aria-label="Previous page"
          className="ax-page-btn"
        >
          <ChevronLeft size={14} />
          {variant === "default" && <span className="hidden sm:inline">Prev</span>}
        </button>

        <div className="ax-pagination-pages">
          {windowItems.map((item, idx) =>
            item === "ellipsis" ? (
              <span key={`ell-${idx}`} className="ax-page-ellipsis mono" aria-hidden="true">
                …
              </span>
            ) : (
              <button
                key={item}
                type="button"
                data-testid={testIdPrefix ? `${testIdPrefix}-page-${item}` : undefined}
                aria-current={item === safePage ? "page" : undefined}
                disabled={loading}
                onClick={() => goPage(item)}
                className={cn("ax-page-btn is-num mono", item === safePage && "is-active")}
              >
                {item}
              </button>
            ),
          )}
        </div>

        <span className="ax-page-mobile-indicator mono">
          Page {safePage} / {safeTotalPages}
        </span>

        <button
          type="button"
          data-testid={testIdPrefix ? `${testIdPrefix}-next` : undefined}
          disabled={loading || !canNext}
          onClick={() => goPage(safePage + 1)}
          aria-label="Next page"
          className="ax-page-btn"
        >
          {variant === "default" && <span className="hidden sm:inline">Next</span>}
          <ChevronRight size={14} />
        </button>
      </div>
    </nav>
  );
}
