import { describe, expect, it, vi, beforeEach } from "vitest";
import { act, renderHook } from "@testing-library/react";
import type { ReactNode } from "react";
import { column, measure, type ColumnFilter } from "@/lib/dax";
import { ModelFiltersProvider } from "@/components/model-filters-provider";
import { useModelFilters } from "./model-filters.context";
import { parseModelDate, useModelQuery, useSlicerValues, withoutColumns } from "./use-model-query";
import { daxLiteral } from "@/lib/dax";

describe("withoutColumns", () => {
    it("drops columns and their values by raw name", () => {
        const table = {
            columns: [{ name: "Date[MonthLabel]", dataType: "String" }, { name: "Date[MonthNum]", dataType: "Int64" }],
            rows: [["January", 1], ["February", 2]],
        };
        expect(withoutColumns(table, ["Date[MonthNum]", "'Date'[MonthNum]"])).toEqual({
            columns: [{ name: "Date[MonthLabel]", dataType: "String" }],
            rows: [["January"], ["February"]],
        });
        expect(withoutColumns(table, [])).toBe(table);
    });
});

describe("parseModelDate", () => {
    it("reads zone-less model date-times as UTC so they round-trip", () => {
        expect(daxLiteral(parseModelDate("2026-07-01T00:00:00"))).toBe("DATE(2026, 7, 1)");
        expect(parseModelDate("2026-07-01T00:00:00+10:00").toISOString()).toBe("2026-06-30T14:00:00.000Z");
        expect(parseModelDate("2026-07-01").toISOString()).toBe("2026-07-01T00:00:00.000Z");
    });
});

const mockUseSemanticModelQuery = vi.hoisted(() => vi.fn());
vi.mock("./use-semantic-model-query", () => ({ useSemanticModelQuery: mockUseSemanticModelQuery }));

const state = column("Customer", "State", "string");
const month = column("Date", "Month", "dateTime");
const sales = measure("Sales", "Total Sales", { format: "\\$#,0" });
const nsw: ColumnFilter = { column: state, op: "in", values: ["NSW"] };

const wrapper = ({ children }: { children: ReactNode }) => (
    <ModelFiltersProvider initialFilters={{ "'Customer'[State]": nsw }}>{children}</ModelFiltersProvider>
);

function lastQuery(): string {
    return mockUseSemanticModelQuery.mock.calls.at(-1)?.[0].query;
}

beforeEach(() => {
    mockUseSemanticModelQuery.mockReset();
    mockUseSemanticModelQuery.mockReturnValue({ data: undefined, isLoading: false, error: undefined, refetch: vi.fn() });
});

describe("useModelQuery", () => {
    it("applies shared filters and shapes a successful result", () => {
        mockUseSemanticModelQuery.mockReturnValue({
            data: {
                status: "success",
                requestId: "r1",
                table: {
                    columns: [{ name: "Date[Month]", dataType: "DateTime" }, { name: "[Total Sales]", dataType: "Decimal" }],
                    rows: [["2026-07-01T00:00:00", 1200]],
                },
            },
            isLoading: false,
            error: undefined,
            refetch: vi.fn(),
        });

        const { result } = renderHook(
            () => useModelQuery({ connection: "sales", groupBy: [month], measures: [sales], top: 12 }),
            { wrapper },
        );

        expect(lastQuery()).toContain("TREATAS({\"NSW\"}, 'Customer'[State])");
        expect(mockUseSemanticModelQuery.mock.calls.at(-1)?.[0].connection).toBe("sales");
        expect(result.current.table?.columns).toEqual([
            { name: "month", displayName: "Month" },
            { name: "total_sales", displayName: "Total Sales", format: "\\$#,0" },
        ]);
    });

    it("can ignore shared filters", () => {
        renderHook(
            () => useModelQuery({ connection: "sales", measures: [sales], top: 1 }, { ignoreSharedFilters: true }),
            { wrapper },
        );
        expect(lastQuery()).not.toContain("TREATAS");
    });

    it("works without a provider", () => {
        renderHook(() => useModelQuery({ connection: "sales", measures: [sales], top: 1 }));
        expect(lastQuery()).toContain("[Total Sales]");
    });

    it("reports build errors through error and stays idle", () => {
        const { result } = renderHook(() => useModelQuery({ connection: "sales", measures: [sales], top: 0 }));
        expect(result.current.error?.message).toContain("top must be");
        expect(lastQuery()).toBe("");
    });

    it("re-queries when a shared filter changes", () => {
        const { result } = renderHook(
            () => ({ filters: useModelFilters(), q: useModelQuery({ connection: "sales", measures: [sales], top: 1 }) }),
            { wrapper },
        );
        act(() => result.current.filters.setFilter(state, { column: state, op: "in", values: ["QLD"] }));
        expect(lastQuery()).toContain('TREATAS({"QLD"}');
    });
});

describe("useSlicerValues", () => {
    it("ignores its own column and returns the distinct values", () => {
        mockUseSemanticModelQuery.mockReturnValue({
            data: {
                status: "success",
                requestId: "r2",
                table: { columns: [{ name: "Customer[State]", dataType: "String" }], rows: [["NSW"], ["VIC"], [null]] },
            },
            isLoading: false,
            error: undefined,
            refetch: vi.fn(),
        });

        const { result } = renderHook(() => useSlicerValues("sales", state), { wrapper });

        expect(lastQuery()).not.toContain("TREATAS");
        expect(lastQuery()).toContain("TOPN(\n    500,");
        expect(result.current.values).toEqual(["NSW", "VIC"]);
    });
});
