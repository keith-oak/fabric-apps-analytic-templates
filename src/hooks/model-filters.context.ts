import { createContext, useContext } from "react";
import type { ColumnFilter, ColumnRef, FilterState } from "@/lib/dax";

export interface ModelFiltersContextValue {
    filters: FilterState;
    /** Sets the filter on one column; `null` or an empty `in` list clears it. */
    setFilter: (column: ColumnRef, filter: ColumnFilter | null) => void;
    clearFilters: () => void;
}

export const ModelFiltersContext = createContext<ModelFiltersContextValue | undefined>(undefined);

const EMPTY: ModelFiltersContextValue = {
    filters: {},
    setFilter: () => {
        throw new Error("setFilter needs a <ModelFiltersProvider> above this component.");
    },
    clearFilters: () => {},
};

/**
 * Shared page filters. Outside a `ModelFiltersProvider` this returns an empty,
 * read-only filter set, so `useModelQuery` also works on pages without slicers.
 */
export function useModelFilters(): ModelFiltersContextValue {
    return useContext(ModelFiltersContext) ?? EMPTY;
}
