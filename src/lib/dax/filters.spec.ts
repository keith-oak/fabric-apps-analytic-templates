import { describe, expect, it } from "vitest";
import { applicableFilters, setFilter } from "./filters";
import type { ColumnFilter } from "./query-builder";
import { column } from "./refs";

const state = column("Customer", "State", "string");
const year = column("Date", "Year", "int64");
const nsw: ColumnFilter = { column: state, op: "in", values: ["NSW"] };
const fy26: ColumnFilter = { column: year, op: "in", values: [2026] };

describe("setFilter", () => {
    it("sets, replaces, and clears one column's filter", () => {
        const one = setFilter({}, state, nsw);
        expect(Object.values(one)).toEqual([nsw]);

        const vic: ColumnFilter = { column: state, op: "in", values: ["VIC"] };
        expect(Object.values(setFilter(one, state, vic))).toEqual([vic]);
        expect(setFilter(one, state, null)).toEqual({});
    });

    it("treats an empty value list as cleared", () => {
        expect(setFilter(setFilter({}, state, nsw), state, { column: state, op: "in", values: [] })).toEqual({});
    });

    it("returns the same state when clearing a column with no filter", () => {
        const s = setFilter({}, state, nsw);
        expect(setFilter(s, year, null)).toBe(s);
    });
});

describe("applicableFilters", () => {
    const state2 = setFilter(setFilter({}, state, nsw), year, fy26);

    it("combines shared and own filters", () => {
        const own: ColumnFilter = { column: year, op: "between", min: 2020 };
        expect(applicableFilters(state2, [own])).toEqual([nsw, fy26, own]);
    });

    it("leaves out ignored columns", () => {
        expect(applicableFilters(state2, [], [state])).toEqual([fy26]);
    });
});
