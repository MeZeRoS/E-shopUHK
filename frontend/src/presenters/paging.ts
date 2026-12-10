import { formatInteger } from "./formatting";

export interface PagerState {
  page: number;
  pageCount: number;
  total: string;
  hasPrevious: boolean;
  hasNext: boolean;
}

export const EMPTY_PAGER: PagerState = { page: 1, pageCount: 1, total: "0", hasPrevious: false, hasNext: false };

export function toPager(result: { total: number; page: number; pageSize: number }): PagerState {
  const pageCount = Math.max(1, Math.ceil(result.total / result.pageSize));
  return {
    page: result.page,
    pageCount,
    total: formatInteger(result.total),
    hasPrevious: result.page > 1,
    hasNext: result.page < pageCount,
  };
}
