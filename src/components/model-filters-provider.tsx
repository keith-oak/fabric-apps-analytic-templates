import { useCallback, useMemo, useState, type ReactNode } from "react";
import { setFilter as applyFilter, type ColumnFilter, type ColumnRef, type FilterState } from "@/lib/dax";
import { ModelFiltersContext } from "@/hooks/model-filters.context";

interface ModelFiltersProviderProps {
    children: ReactNode;
    /** Filters the page starts with, e.g. the current financial year. */
    initialFilters?: FilterState;
}

/**
 * Holds the filter selections every `useModelQuery` below it applies, so a
 * slicer or a chart click cross-filters the rest of the page.
 */
export function ModelFiltersProvider({ children, initialFilters = {} }: ModelFiltersProviderProps) {
    const [filters, setFilters] = useState<FilterState>(initialFilters);

    const setFilter = useCallback((column: ColumnRef, filter: ColumnFilter | null) => {
        setFilters((state) => applyFilter(state, column, filter));
    }, []);
    const clearFilters = useCallback(() => setFilters({}), []);

    const value = useMemo(() => ({ filters, setFilter, clearFilters }), [filters, setFilter, clearFilters]);
    return <ModelFiltersContext.Provider value={value}>{children}</ModelFiltersContext.Provider>;
}
