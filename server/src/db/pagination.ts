export interface PaginationMetaDTO {
  page: number;
  pageSize: number;
  total: number;
  totalPages: number;
  hasNext: boolean;
  hasPrev: boolean;
}

export interface ParsedPagination {
  page: number;
  pageSize: number;
  offset: number;
  explicitPagination: boolean;
}

export interface PaginationInput {
  page?: unknown;
  pageSize?: unknown;
  limit?: unknown;
  offset?: unknown;
}

export interface PaginationParseOptions {
  defaultPageSize: number;
  legacyDefaultPageSize?: number;
  maxPageSize: number;
  maxOffset?: number;
}

export function parsePaginationParams(
  input: PaginationInput | undefined,
  opts: PaginationParseOptions,
): ParsedPagination {
  const safeDefault = Math.min(Math.max(1, Math.floor(opts.defaultPageSize)), opts.maxPageSize);
  const maxOffset = Math.max(0, Math.floor(opts.maxOffset ?? 100_000));
  const rawInput = input ?? {};

  const hasPage =
    rawInput.page !== undefined && rawInput.page !== null && String(rawInput.page).trim() !== "";
  const hasOffset =
    rawInput.offset !== undefined && rawInput.offset !== null && String(rawInput.offset).trim() !== "";
  const hasPageSize =
    rawInput.pageSize !== undefined &&
    rawInput.pageSize !== null &&
    String(rawInput.pageSize).trim() !== "";
  const hasLimit =
    rawInput.limit !== undefined && rawInput.limit !== null && String(rawInput.limit).trim() !== "";
  const rawSize = hasPageSize ? rawInput.pageSize : rawInput.limit;
  const hasSize = hasPageSize || hasLimit;
  const explicitPagination = hasPage || hasOffset || hasSize;

  if (!explicitPagination && opts.legacyDefaultPageSize !== undefined) {
    return {
      page: 1,
      pageSize: Math.max(1, Math.floor(opts.legacyDefaultPageSize)),
      offset: 0,
      explicitPagination: false,
    };
  }

  let pageSize = safeDefault;
  if (hasSize) {
    const parsedSize = Math.floor(Number(rawSize));
    if (Number.isFinite(parsedSize) && parsedSize >= 1) {
      pageSize = Math.min(parsedSize, opts.maxPageSize);
    }
  }

  let page = 1;
  let offset = 0;
  if (hasPage) {
    const parsedPage = Math.floor(Number(rawInput.page));
    page = Number.isFinite(parsedPage) && parsedPage >= 1 ? parsedPage : 1;
    offset = (page - 1) * pageSize;
    if (offset > maxOffset) {
      page = Math.max(1, Math.floor(maxOffset / pageSize) + 1);
      offset = (page - 1) * pageSize;
    }
  } else if (hasOffset) {
    const parsedOffset = Math.floor(Number(rawInput.offset));
    offset = Number.isFinite(parsedOffset) && parsedOffset >= 0 ? Math.min(parsedOffset, maxOffset) : 0;
    page = Math.floor(offset / pageSize) + 1;
  }

  return {
    page,
    pageSize,
    offset,
    explicitPagination,
  };
}

export function buildPaginationMeta(
  total: number,
  page: number,
  pageSize: number,
): PaginationMetaDTO {
  const safeTotal = Math.max(0, Math.floor(Number.isFinite(total) ? total : 0));
  const safeSize = Math.max(1, Math.floor(Number.isFinite(pageSize) ? pageSize : 1));
  const safePage = Math.max(1, Math.floor(Number.isFinite(page) ? page : 1));
  const totalPages = safeTotal === 0 ? 0 : Math.ceil(safeTotal / safeSize);

  return {
    page: safePage,
    pageSize: safeSize,
    total: safeTotal,
    totalPages,
    hasNext: safePage * safeSize < safeTotal,
    hasPrev: safePage > 1,
  };
}
