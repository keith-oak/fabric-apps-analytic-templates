import type { ColumnDef } from "@microsoft/fabric-visuals-core";
import type { ColumnMetadataMap } from "@/lib/to-data-table";
import {
    bracket,
    daxLiteral,
    quoteTable,
    refExpr,
    refLabel,
    type ColumnRef,
    type FieldRef,
    type FilterValue,
    type MeasureRef,
} from "./refs";

/**
 * Filters a single column. `in` / `notIn` take a value list; `between` takes an
 * inclusive range where either end may be omitted.
 */
export type ColumnFilter =
    | { readonly column: ColumnRef; readonly op: "in" | "notIn"; readonly values: readonly FilterValue[] }
    | { readonly column: ColumnRef; readonly op: "between"; readonly min?: FilterValue; readonly max?: FilterValue };

/**
 * A measure in the select list. `as` converts the value in DAX so a result
 * cannot fail with an `overflow` error (Int64 or fixed decimal beyond
 * `Number.MAX_SAFE_INTEGER`): `double` keeps it numeric but approximate, `text`
 * returns it as a string.
 */
export type MeasureSelection =
    | MeasureRef
    | { readonly measure: MeasureRef; readonly as?: "double" | "text"; readonly name?: string };

export interface OrderBy {
    readonly field: FieldRef;
    readonly direction?: "asc" | "desc";
}

export interface ModelQuerySpec {
    /** Connector name from `rayfin/rayfin.yml`. */
    readonly connection: string;
    readonly groupBy?: readonly ColumnRef[];
    readonly measures?: readonly MeasureSelection[];
    readonly filters?: readonly ColumnFilter[];
    readonly orderBy?: readonly OrderBy[];
    /**
     * Row cap, applied with `TOPN`. Required: the connector has no default cap
     * and the session cache keeps every result, so every query is bounded.
     */
    readonly top: number;
}

export interface ModelQuery {
    readonly connection: string;
    readonly query: string;
    readonly columnMetadata: ColumnMetadataMap;
    /**
     * Raw output names of columns added only to sort by (a column's Sort By
     * Column). `useModelQuery` drops them; charts keep data order with `sort: null`.
     */
    readonly internalColumns: readonly string[];
}

/** executeQueries returns at most 100,000 rows and 1,000,000 values (rows x columns) per query. */
export const MAX_TOP = 100_000;
export const MAX_VALUES = 1_000_000;

interface ResolvedMeasure {
    readonly ref: MeasureRef;
    readonly alias: string;
    readonly as?: "double" | "text";
}

function resolveMeasure(selection: MeasureSelection): ResolvedMeasure {
    if ("kind" in selection) {
        return { ref: selection, alias: selection.measure };
    }
    return { ref: selection.measure, alias: selection.name ?? selection.measure.measure, as: selection.as };
}

function measureExpr(measure: ResolvedMeasure): string {
    const expr = refExpr(measure.ref);
    if (measure.as === "double") {
        return `CONVERT(${expr}, DOUBLE)`;
    }
    if (measure.as === "text") {
        return `CONVERT(${expr}, STRING)`;
    }
    return expr;
}

export function filterExpr(filter: ColumnFilter): string {
    const col = refExpr(filter.column);
    if (filter.op === "between") {
        const bounds = [
            filter.min !== undefined ? `${col} >= ${daxLiteral(filter.min)}` : undefined,
            filter.max !== undefined ? `${col} <= ${daxLiteral(filter.max)}` : undefined,
        ].filter((b): b is string => b !== undefined);
        if (bounds.length === 0) {
            throw new Error(`A between filter on ${col} needs min, max, or both.`);
        }
        return `FILTER(ALL(${col}), ${bounds.join(" && ")})`;
    }
    const list = `{${filter.values.map(daxLiteral).join(", ")}}`;
    return filter.op === "in"
        ? `TREATAS(${list}, ${col})`
        : `FILTER(ALL(${col}), NOT ${col} IN ${list})`;
}

/** `Total Sales (AUD)` -> `total_sales_aud`; Vega-Lite and DataGrid need bracket- and dot-free field names. */
export function safeName(label: string): string {
    const slug = label
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, "_")
        .replace(/^_+|_+$/g, "");
    return slug.length > 0 ? slug : "field";
}

function uniqueNames(labels: readonly string[]): string[] {
    const seen = new Map<string, number>();
    return labels.map((label) => {
        const base = safeName(label);
        const count = seen.get(base) ?? 0;
        seen.set(base, count + 1);
        return count === 0 ? base : `${base}_${count + 1}`;
    });
}

/**
 * Builds a bounded `SUMMARIZECOLUMNS` query from typed refs, plus the
 * `columnMetadata` for `toDataTable`, so neither the DAX nor the metadata is
 * written by hand.
 *
 * - Columns with a Sort By Column are ordered by it (the sort column is added
 *   to the query and listed in `internalColumns`).
 * - `TOPN` keeps ties, so every group column is appended as a tie-breaker and
 *   `top` is a hard cap.
 * - Column outputs are keyed `Table[Column]` (what the service returns) and
 *   `'Table'[Column]`; measure outputs are keyed `[alias]`.
 */
export function buildModelQuery(spec: ModelQuerySpec): ModelQuery {
    const groupBy = spec.groupBy ?? [];
    const measures = (spec.measures ?? []).map(resolveMeasure);

    if (groupBy.length === 0 && measures.length === 0) {
        throw new Error("A model query needs at least one groupBy column or measure.");
    }
    const aliases = new Set<string>();
    for (const m of measures) {
        if (aliases.has(m.alias)) {
            throw new Error(`Duplicate measure alias "${m.alias}"; give one a distinct name.`);
        }
        aliases.add(m.alias);
    }

    const groupExprs = new Set(groupBy.map(refExpr));
    const sortColumns: ColumnRef[] = [];
    const sortExprFor = new Map<string, string>();
    for (const c of groupBy) {
        if (!c.sortBy || c.sortBy === c.column) continue;
        const sortCol: ColumnRef = { kind: "column", table: c.table, column: c.sortBy, dataType: "unknown" };
        sortExprFor.set(refExpr(c), refExpr(sortCol));
        if (!groupExprs.has(refExpr(sortCol)) && !sortColumns.some((s) => refExpr(s) === refExpr(sortCol))) {
            sortColumns.push(sortCol);
        }
    }

    const outputColumns = groupBy.length + sortColumns.length + measures.length;
    const maxTop = Math.min(MAX_TOP, Math.floor(MAX_VALUES / outputColumns));
    if (!Number.isInteger(spec.top) || spec.top < 1 || spec.top > maxTop) {
        throw new Error(
            `top must be an integer from 1 to ${maxTop} for ${outputColumns} output columns; received ${spec.top}.`,
        );
    }

    const args = [
        ...groupBy.map(refExpr),
        ...sortColumns.map(refExpr),
        ...(spec.filters ?? []).map(filterExpr),
        ...measures.map((m) => `"${m.alias.replaceAll('"', '""')}", ${measureExpr(m)}`),
    ];

    const outputExpr = (field: FieldRef): string => {
        if (field.kind === "column") {
            const expr = refExpr(field);
            if (!groupExprs.has(expr)) {
                throw new Error(`Cannot order by ${expr}: it is not in groupBy.`);
            }
            return sortExprFor.get(expr) ?? expr;
        }
        const selected = measures.find((m) => refExpr(m.ref) === refExpr(field));
        if (!selected) {
            throw new Error(`Cannot order by ${refExpr(field)}: it is not in measures.`);
        }
        return bracket(selected.alias);
    };

    const requested: OrderBy[] = spec.orderBy?.length
        ? [...spec.orderBy]
        : measures.length > 0
            ? [{ field: measures[0].ref, direction: "desc" }]
            : [{ field: groupBy[0], direction: "asc" }];
    const order = requested.map((o) => ({ expr: outputExpr(o.field), desc: o.direction === "desc" }));
    for (const c of groupBy) {
        const expr = sortExprFor.get(refExpr(c)) ?? refExpr(c);
        if (!order.some((o) => o.expr === expr)) {
            order.push({ expr, desc: false });
        }
    }

    const query = [
        "EVALUATE",
        "TOPN(",
        `    ${spec.top},`,
        "    SUMMARIZECOLUMNS(",
        args.map((a) => `        ${a}`).join(",\n"),
        "    ),",
        `    ${order.map((o) => `${o.expr}, ${o.desc ? "DESC" : "ASC"}`).join(", ")}`,
        ")",
        `ORDER BY ${order.map((o) => `${o.expr}${o.desc ? " DESC" : ""}`).join(", ")}`,
    ].join("\n");

    const columnKeys = (c: ColumnRef) => [`${c.table}[${c.column}]`, `${quoteTable(c.table)}[${c.column}]`];
    const fields: { keys: string[]; def: Omit<ColumnDef, "name">; label: string }[] = [
        ...groupBy.map((c) => ({
            keys: columnKeys(c),
            label: refLabel(c),
            def: { displayName: refLabel(c), ...(c.format ? { format: c.format } : {}) },
        })),
        ...sortColumns.map((c) => ({ keys: columnKeys(c), label: `${c.column} sort`, def: {} })),
        ...measures.map((m) => {
            const label = m.alias === m.ref.measure ? refLabel(m.ref) : m.alias;
            return {
                keys: [`[${m.alias}]`],
                label,
                def: { displayName: label, ...(m.ref.format && m.as !== "text" ? { format: m.ref.format } : {}) },
            };
        }),
    ];
    const names = uniqueNames(fields.map((f) => f.label));
    const columnMetadata: ColumnMetadataMap = {};
    fields.forEach((field, i) => {
        for (const key of field.keys) {
            columnMetadata[key] = { name: names[i], ...field.def };
        }
    });

    return {
        connection: spec.connection,
        query,
        columnMetadata,
        internalColumns: sortColumns.flatMap(columnKeys),
    };
}
