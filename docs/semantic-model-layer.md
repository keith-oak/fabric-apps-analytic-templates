# Semantic model layer

The Data App template reaches a Power BI semantic model through a Rayfin **query connector**:
one `executeQuery` operation that takes a DAX string and returns untyped rows. Unlike data
entities (`@entity`, `@text`, `@one`/`@many`), semantic models get no codegen — the connector
generator skips them (`dialect: null`). This repo adds a thin typed layer on top.

## Gaps and what covers them

| Gap in the connector | Covered by |
| --- | --- |
| No typed schema; rows keyed by strings like `Sales[Amount]` | `npm run model:codegen -- <connector>` → `src/models/<connector>.ts` |
| Hand-written DAX and `columnMetadata` per visual | `buildModelQuery()` derives both from typed refs |
| No default row cap; unbounded results fill the session cache | `top` is required, applied with `TOPN` plus tie-breakers, and checked against the 100k-row / 1M-value API limit |
| Text sort order for labels like month names | Sort By Column from the model is applied automatically |
| `overflow` errors for Int64 / fixed-decimal beyond `MAX_SAFE_INTEGER` | `{ measure, as: "double" \| "text" }` converts in DAX |
| No shared filter context or slicers | `ModelFiltersProvider`, `useModelQuery()`, `useSlicerValues()` |
| DAX injection through filter values | Identifiers and literals are escaped in one place (`src/lib/dax/refs.ts`) |
| Opaque access failures (sign-in vs workspace vs Build vs capacity) | `npm run model:doctor -- <connector>` |

## Workflow

```bash
npx rayfin login
npx rayfin connector add --type fabric-semanticmodel --name sales --workspace-id <ws> --item-id <model>
npm run model:doctor -- sales      # access + INFO.VIEW probe, with a specific fix on failure
npm run model:codegen -- sales     # writes src/models/sales.ts (add --include-hidden for hidden objects)
```

Re-run codegen after the model changes and commit the diff — a removed column or measure then
fails `tsc` instead of failing at runtime.

## Generated refs

```ts
// src/models/sales.ts (generated)
export const salesModel = {
    connection: "sales",
    tables: {
        "Customer": { "State": column("Customer", "State", "string"), ... },
        "Sales": {
            "Amount": column("Sales", "Amount", "decimal", { format: "#,0.00" }),
            "Total Sales": measure("Sales", "Total Sales", { format: "\\$#,0" }),
        },
    },
    relationships: [{ from: "Sales[CustomerKey]", to: "Customer[CustomerKey]", cardinality: "many-to-one", ... }],
} as const;
```

Hidden objects, auto date tables (`LocalDateTable_*`) and `RowNumber-*` columns are left out.

## Query factories (works with `npm run validate:visual`)

```ts
// src/queries/sales/sales-by-state.ts
import { buildModelQuery } from "@/lib/dax";
import { salesModel } from "@/models/sales";
import vegaLiteSpec from "./sales-by-state.json";

const { Customer, Sales } = salesModel.tables;

export function salesByState(top = 10) {
    return {
        ...buildModelQuery({
            connection: salesModel.connection,
            groupBy: [Customer.State],
            measures: [Sales["Total Sales"]],
            top,
        }),
        vegaLiteSpec, // fields: "state", "total_sales"
    };
}
```

`buildModelQuery` produces:

```dax
EVALUATE
TOPN(
    10,
    SUMMARIZECOLUMNS(
        'Customer'[State],
        "Total Sales", [Total Sales]
    ),
    [Total Sales], DESC
)
ORDER BY [Total Sales] DESC
```

and `columnMetadata` keyed by the raw output names (`Customer[State]`, `'Customer'[State]`,
`[Total Sales]`) with Vega-safe `name`s (`state`, `total_sales`), display names and the model's
format strings.

Filters: `{ column, op: "in" | "notIn", values }` or `{ column, op: "between", min?, max? }`.
Values may be strings, numbers, booleans or `Date`s (rendered from UTC components).

## Components with shared filters

```tsx
const { Customer, Sales, Date: Calendar } = salesModel.tables;

<ModelFiltersProvider>
    <StateSlicer />
    <SalesByMonth />
</ModelFiltersProvider>

function StateSlicer() {
    const { setFilter } = useModelFilters();
    const { values } = useSlicerValues(salesModel.connection, Customer.State); // ignores its own column
    return <select multiple onChange={(e) => setFilter(Customer.State, {
        column: Customer.State, op: "in", values: [...e.target.selectedOptions].map((o) => o.value),
    })}>{values.map((v) => <option key={String(v)}>{String(v)}</option>)}</select>;
}

function SalesByMonth() {
    const { theme } = useThemeContext();
    const { table, isLoading, error } = useModelQuery({
        connection: salesModel.connection,
        groupBy: [Calendar.Month],
        measures: [Sales["Total Sales"]],
        orderBy: [{ field: Calendar.Month }],
        top: 36,
    });
    if (error) return <ErrorState error={error} />;
    if (isLoading || !table) return <Loading />;
    return <VegaVisual spec={salesByMonthSpec} data={table} theme={theme} />;
}
```

`useModelQuery` still goes through `useSemanticModelQuery`, so caching, error categories and
`refetch` behave as before. Build errors (for example a missing `top`) come back through `error`.
Pass `{ ignoreSharedFilters: true }` (or a column list) to opt a visual out.

## Model feature coverage

Verified live against a production Direct Lake + Import model (25+ tables, ~2,300 columns,
~100 measures, inactive relationships, a calculation group and a field parameter) in October 2026.

| Model feature | Handling | Verified |
| --- | --- | --- |
| `INFO.VIEW.*` over executeQueries | Works (the API's "no INFO functions" note does not apply to the VIEW variants) | Live |
| Output names | Columns `Table[Column]` (unquoted), measures `[alias]` | Live |
| Sort By Column (`MonthLabel` by `MonthNum`) | Codegen records `sortBy` and keeps the hidden sort column; the builder orders by it and drops it from the table. In Vega-Lite use `"sort": null` to keep that order | Live |
| `TOPN` ties | Returns every tied row (10 rows for `TOPN(5)`); the builder appends group columns as tie-breakers | Live |
| executeQueries caps | 100,000 rows / 1,000,000 values / 15 MB per query; `top` is validated against rows x output columns | Docs |
| Measure format strings | Often only in `FormatStringDefinition` (a DAX expression): a string literal becomes `format`, anything else `dynamicFormat: true` (no format) | Live |
| Data types | INFO.VIEW reports `Text`, `Integer`, `Number`, `Date`, `True/False`; measures carry `dataType` so `int64` overflow risks are visible | Live |
| Storage modes | Recorded per table in `tableInfo`; `model:doctor` summarises them | Live |
| Inactive relationships | Listed with `active: false`; only usable through `USERELATIONSHIP` in a model measure | Live |
| Date-times | Returned without a zone (`2030-12-30T00:00:00.000`); `parseModelDate` reads them as UTC | Live |
| Calculation groups | Marked `kind: "calculationGroup"`; filter the name column with `op: "in"` to apply items (e.g. `Time Intelligence` = `YTD` gives running totals) | Live |
| Field parameters | Detected by `NAMEOF(` in the table expression and excluded (`Metric Picker`) | Live |
| Hidden objects | Excluded unless `--include-hidden` (sort-by targets always kept) | Live |
| Auto date/time tables, `RowNumber-*` | Excluded | Live |
| Row-level security | Enforced by the model for the signed-in user (connector `auth.type: delegated`) | — |
| Object-level security | Codegen runs as the developer; a user without access to a column gets a query error | — |
| Hierarchies, display folders, translations, perspectives | Ignored; hierarchy levels work as plain columns | — |
| Writeback | Not possible; use Rayfin data entities or a SQL connector | — |

Other executeQueries limits: 120 queries per minute per user; service principals cannot query models
with RLS; Azure Analysis Services live connections are unsupported; the tenant setting
"Dataset Execute Queries REST API" must be on (`model:doctor` diagnoses it).
