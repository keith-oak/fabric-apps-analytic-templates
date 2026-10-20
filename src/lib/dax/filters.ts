import type { ColumnFilter } from "./query-builder";
import { columnKey, type ColumnRef } from "./refs";

/** Shared page filters, one entry per column, keyed by `columnKey()`. */
export type FilterState = Readonly<Record<string, ColumnFilter>>;

/** Sets or clears (`null`) the filter on one column. An empty `in` list clears it too. */
export function setFilter(state: FilterState, column: ColumnRef, filter: ColumnFilter | null): FilterState {
    const key = columnKey(column);
    const isEmpty = filter === null || (filter.op !== "between" && filter.values.length === 0);
    if (isEmpty) {
        if (!(key in state)) {
            return state;
        }
        const next = { ...state };
        delete next[key];
        return next;
    }
    return { ...state, [key]: filter };
}

/**
 * Shared filters that apply to one query: everything except filters on the
 * `ignore` columns (a slicer ignores its own column so it still lists every
 * option), followed by the query's own filters.
 */
export function applicableFilters(
    state: FilterState,
    own: readonly ColumnFilter[] = [],
    ignore: readonly ColumnRef[] = [],
): ColumnFilter[] {
    const ignored = new Set(ignore.map(columnKey));
    return [
        ...Object.entries(state)
            .filter(([key]) => !ignored.has(key))
            .map(([, filter]) => filter),
        ...own,
    ];
}
