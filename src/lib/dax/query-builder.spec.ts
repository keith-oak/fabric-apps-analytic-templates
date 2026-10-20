import { describe, expect, it } from "vitest";
import { buildModelQuery, filterExpr, safeName } from "./query-builder";
import { column, measure } from "./refs";

const state = column("Customer", "State", "string");
const month = column("Date", "Month", "dateTime", { format: "mmm yyyy" });
const orderDate = column("Date", "Date", "dateTime");
const sales = measure("Sales", "Total Sales", { format: "\\$#,0" });
const units = measure("Sales", "Units", { format: "#,0" });

describe("buildModelQuery", () => {
    it("builds a bounded SUMMARIZECOLUMNS query ordered by the first measure", () => {
        const { connection, query } = buildModelQuery({
            connection: "sales",
            groupBy: [state],
            measures: [sales],
            top: 10,
        });
        expect(connection).toBe("sales");
        expect(query).toBe([
            "EVALUATE",
            "TOPN(",
            "    10,",
            "    SUMMARIZECOLUMNS(",
            "        'Customer'[State],",
            '        "Total Sales", [Total Sales]',
            "    ),",
            "    [Total Sales], DESC, 'Customer'[State], ASC",
            ")",
            "ORDER BY [Total Sales] DESC, 'Customer'[State]",
        ].join("\n"));
    });

    it("orders by the first group column when there are no measures", () => {
        const { query } = buildModelQuery({ connection: "sales", groupBy: [state], top: 500 });
        expect(query).toContain("'Customer'[State], ASC");
        expect(query).toContain("ORDER BY 'Customer'[State]");
    });

    it("applies explicit ordering and filters", () => {
        const { query } = buildModelQuery({
            connection: "sales",
            groupBy: [month],
            measures: [sales, units],
            filters: [{ column: state, op: "in", values: ["NSW", "VIC"] }],
            orderBy: [{ field: month, direction: "asc" }, { field: units, direction: "desc" }],
            top: 24,
        });
        expect(query).toContain('TREATAS({"NSW", "VIC"}, \'Customer\'[State])');
        expect(query).toContain("'Date'[Month], ASC, [Units], DESC");
        expect(query).toContain("ORDER BY 'Date'[Month], [Units] DESC");
    });

    it("converts overflow-prone measures and drops the number format for text", () => {
        const { query, columnMetadata } = buildModelQuery({
            connection: "sales",
            measures: [{ measure: sales, as: "double" }, { measure: units, as: "text", name: "Units (text)" }],
            top: 1,
        });
        expect(query).toContain('"Total Sales", CONVERT([Total Sales], DOUBLE)');
        expect(query).toContain('"Units (text)", CONVERT([Units], STRING)');
        expect(columnMetadata["[Total Sales]"]).toEqual({ name: "total_sales", displayName: "Total Sales", format: "\\$#,0" });
        expect(columnMetadata["[Units (text)]"]).toEqual({ name: "units_text", displayName: "Units (text)" });
    });

    it("generates column metadata keyed by every raw output name form", () => {
        const { columnMetadata } = buildModelQuery({
            connection: "sales",
            groupBy: [month],
            measures: [sales],
            top: 12,
        });
        const monthDef = { name: "month", displayName: "Month", format: "mmm yyyy" };
        expect(columnMetadata["Date[Month]"]).toEqual(monthDef);
        expect(columnMetadata["'Date'[Month]"]).toEqual(monthDef);
        expect(columnMetadata["[Total Sales]"]?.name).toBe("total_sales");
    });

    it("keeps Vega-safe names unique", () => {
        const { columnMetadata } = buildModelQuery({
            connection: "sales",
            groupBy: [month, orderDate, column("Order", "Date", "dateTime")],
            top: 5,
        });
        expect(columnMetadata["Date[Date]"]?.name).toBe("date");
        expect(columnMetadata["Order[Date]"]?.name).toBe("date_2");
    });

    it.each([0, -1, 1.5, 100_001, Number.NaN])("rejects top = %s", (top) => {
        expect(() => buildModelQuery({ connection: "sales", groupBy: [state], top })).toThrow("top must be");
    });

    it("caps top by the 1,000,000-value limit across output columns", () => {
        const measures = Array.from({ length: 19 }, (_, i) => measure("Sales", `M${i}`));
        expect(() => buildModelQuery({ connection: "sales", groupBy: [state], measures, top: 50_000 })).not.toThrow();
        expect(() => buildModelQuery({ connection: "sales", groupBy: [state], measures, top: 50_001 }))
            .toThrow("from 1 to 50000 for 20 output columns");
    });

    it("orders by a column's Sort By Column and marks it internal", () => {
        const monthLabel = column("Date", "MonthLabel", "string", { sortBy: "MonthNum" });
        const { query, columnMetadata, internalColumns } = buildModelQuery({
            connection: "sales",
            groupBy: [monthLabel],
            measures: [sales],
            orderBy: [{ field: monthLabel }],
            top: 12,
        });
        expect(query).toContain("        'Date'[MonthLabel],\n        'Date'[MonthNum],");
        expect(query).toContain("    'Date'[MonthNum], ASC\n)");
        expect(query).toContain("ORDER BY 'Date'[MonthNum]");
        expect(internalColumns).toEqual(["Date[MonthNum]", "'Date'[MonthNum]"]);
        expect(columnMetadata["Date[MonthNum]"]?.name).toBe("monthnum_sort");
    });

    it("does not add a sort column that is already grouped", () => {
        const monthLabel = column("Date", "MonthLabel", "string", { sortBy: "MonthNum" });
        const monthNum = column("Date", "MonthNum", "int64");
        const { internalColumns, query } = buildModelQuery({
            connection: "sales", groupBy: [monthLabel, monthNum], top: 12,
        });
        expect(internalColumns).toEqual([]);
        const summarize = query.split("SUMMARIZECOLUMNS(")[1].split("    ),")[0];
        expect(summarize.match(/'Date'\[MonthNum\]/g)).toHaveLength(1);
    });

    it("breaks TOPN ties on every group column so top is a hard cap", () => {
        const { query } = buildModelQuery({
            connection: "sales", groupBy: [state, month], measures: [sales], top: 5,
        });
        expect(query).toContain("[Total Sales], DESC, 'Customer'[State], ASC, 'Date'[Month], ASC");
    });

    it("rejects empty selections, duplicate aliases, and ordering by unselected fields", () => {
        expect(() => buildModelQuery({ connection: "sales", top: 5 })).toThrow("at least one");
        expect(() => buildModelQuery({ connection: "sales", measures: [sales, sales], top: 5 })).toThrow("Duplicate");
        expect(() => buildModelQuery({
            connection: "sales", groupBy: [state], orderBy: [{ field: month }], top: 5,
        })).toThrow("not in groupBy");
        expect(() => buildModelQuery({
            connection: "sales", groupBy: [state], orderBy: [{ field: units }], top: 5,
        })).toThrow("not in measures");
    });
});

describe("filterExpr", () => {
    it("renders exclusion and range filters", () => {
        expect(filterExpr({ column: state, op: "notIn", values: ["WA"] }))
            .toBe("FILTER(ALL('Customer'[State]), NOT 'Customer'[State] IN {\"WA\"})");
        expect(filterExpr({ column: orderDate, op: "between", min: new Date("2026-01-01T00:00:00Z") }))
            .toBe("FILTER(ALL('Date'[Date]), 'Date'[Date] >= DATE(2026, 1, 1))");
        expect(filterExpr({ column: orderDate, op: "between", min: 1, max: 2 }))
            .toBe("FILTER(ALL('Date'[Date]), 'Date'[Date] >= 1 && 'Date'[Date] <= 2)");
    });

    it("escapes injected values", () => {
        expect(filterExpr({ column: state, op: "in", values: ['x"}) EVALUATE Secrets //'] }))
            .toBe('TREATAS({"x""}) EVALUATE Secrets //"}, \'Customer\'[State])');
    });

    it("rejects an unbounded range", () => {
        expect(() => filterExpr({ column: orderDate, op: "between" })).toThrow("needs min, max");
    });
});

describe("safeName", () => {
    it("slugs labels for Vega-Lite fields", () => {
        expect(safeName("Total Sales (AUD)")).toBe("total_sales_aud");
        expect(safeName("Sales[Amount]")).toBe("sales_amount");
        expect(safeName("!!!")).toBe("field");
    });
});
