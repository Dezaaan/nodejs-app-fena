// Page-number pagination: jump to any page. The total is counted only up to
// a limit, because counting every match costs as much as reading it.
export type OffsetPaginationMeta = {
  page: number;
  pageSize: number;
  // At most the counting limit; see totalItemsCapped.
  totalItems: number;
  totalPages: number;
  // True when there are more items than were counted: show "1,000+".
  totalItemsCapped: boolean;
  // Continues after this page with cursor pagination; null on the last page.
  nextCursor: string | null;
};

// Page-number pagination of filtered results (search, title): no total.
// Matching text costs PostgreSQL more to plan than to run, so a count would
// double the cost of every search. A next page exists when nextCursor is set.
export type UncountedPaginationMeta = {
  page: number;
  pageSize: number;
  nextCursor: string | null;
};

// Cursor pagination: every page costs the same however deep it is, but
// there is no total and no jumping to page N.
export type CursorPaginationMeta = {
  pageSize: number;
  nextCursor: string | null;
};

export type PaginatedResult<T> = {
  items: T[];
  pagination:
    OffsetPaginationMeta | UncountedPaginationMeta | CursorPaginationMeta;
};
