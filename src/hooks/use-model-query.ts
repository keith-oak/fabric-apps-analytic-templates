import { useMemo } from "react";
import type { DataTable } from "@microsoft/fabric-visuals-core";
import type { QueryTable } from "@microsoft/rayfin-connector-fabric-semanticmodel";
import {
    applicableFilters,
    buildModelQuery,
    type ColumnRef,
    type FilterValue,
    type ModelQuerySpec,
} from "@/lib/dax";
import { toDataTable } from "@/lib/to-data-table";
import { useModelFilters } from "./model-filters.context";
import { useSemanticModelQuery } from "./use-semantic-model-query";

export interface UseModelQueryOptions {
    /**
     * Shared filters to leave out. `true` ignores all of them; a column list
     * ignores those columns only (what a slicer does with its own column).
     */
    ignoreSharedFilters?: boolean | readonly ColumnRef[];
    bypassCache?: boolean;
}

export interface UseModelQueryResult {
    /** Ready for `VegaVisual` / `DataGrid`; `undefined` until a successful result arrives. */
    table: DataTable | undefined;
    /** The DAX that ran, for debugging and the visual validator. */
    query: string;
    isLoading: boolean;
    error: Error | undefined;
    refetch: () => Promise<void>;
}

/**
 * Builds a bounded DAX query from typed refs, applies the page's shared
 * filters, runs it through `useSemanticModelQuery` (and its session cache), and
 * shapes the result with generated column metadata.
 *
 * Build errors (for example `top` missing or ordering by an unselected field)
 * surface through `error` rather than throwing during render.
 */
export function useModelQuery(spec: ModelQuerySpec, options: UseModelQueryOptions = {}): UseModelQueryResult {
    const { filters } = useModelFilters();
    const { ignoreSharedFilters = false, bypassCache } = options;

    const ignore = ignoreSharedFilters === true ? undefined : ignoreSharedFilters || [];
    const effectiveFilters = ignore === undefined
        ? [...(spec.filters ?? [])]
        : applicableFilters(filters, spec.filters, ignore);

    // Specs are usually literals recreated every render, so they are memoised by value.
    const specKey = JSON.stringify({ spec, effectiveFilters });
    const built = useMemo(() => {
        try {
            return { ok: true as const, value: buildModelQuery({ ...spec, filters: effectiveFilters }) };
        } catch (err) {
            return { ok: false as const, error: err instanceof Error ? err : new Error(String(err)) };
        }
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [specKey]);

    const { data, isLoading, error, refetch } = useSemanticModelQuery({
        connection: built.ok ? built.value.connection : "",
        query: built.ok ? built.value.query : "",
        bypassCache,
    });

    const table = useMemo(
        () => (built.ok && data?.status === "success"
            ? toDataTable(withoutColumns(data.table, built.value.internalColumns), built.value.columnMetadata)
            : undefined),
        [built, data],
    );

    return {
        table,
        query: built.ok ? built.value.query : "",
        isLoading,
        error: built.ok ? error : built.error,
        refetch,
    };
}

/** Removes columns (and their row values) by raw output name. */
export function withoutColumns(table: QueryTable, names: readonly string[]): QueryTable {
    if (names.length === 0) {
        return table;
    }
    const drop = new Set(names);
    const keep = table.columns.map((c, i) => (drop.has(c.name) ? -1 : i)).filter((i) => i >= 0);
    return {
        columns: keep.map((i) => table.columns[i]),
        rows: table.rows.map((row) => keep.map((i) => row[i])),
    };
}

/**
 * Model date-times carry no zone (`2026-07-01T00:00:00`). Read them as UTC so
 * they round-trip through `daxLiteral`, which renders UTC components.
 */
export function parseModelDate(value: string): Date {
    const hasZone = /(Z|[+-]\d{2}:?\d{2})$/i.test(value);
    return new Date(hasZone || !value.includes("T") ? value : `${value}Z`);
}

/**
 * Distinct values of one column for a slicer, filtered by every other shared
 * filter but not by the slicer's own selection.
 */
export function useSlicerValues(
    connection: string,
    column: ColumnRef,
    top = 500,
): Omit<UseModelQueryResult, "table"> & { values: FilterValue[] } {
    const { table, ...rest } = useModelQuery(
        { connection, groupBy: [column], orderBy: [{ field: column }], top },
        { ignoreSharedFilters: [column] },
    );
    const values = useMemo(
        () => (table?.rows ?? [])
            .map((row) => (row as unknown[])[0])
            .filter((v): v is FilterValue => v !== null && v !== undefined)
            .map((v) => (column.dataType === "dateTime" && typeof v === "string" ? parseModelDate(v) : v)),
        [table, column.dataType],
    );
    return { ...rest, values };
}
