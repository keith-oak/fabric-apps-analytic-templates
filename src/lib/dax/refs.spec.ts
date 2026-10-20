import { describe, expect, it } from "vitest";
import { bracket, column, columnKey, daxLiteral, measure, quoteTable, refExpr, refLabel, stringLiteral } from "./refs";

describe("DAX escaping", () => {
    it("doubles single quotes in table names", () => {
        expect(quoteTable("Owner's Sales")).toBe("'Owner''s Sales'");
    });

    it("doubles closing brackets in column and measure names", () => {
        expect(bracket("Net [AUD]")).toBe("[Net [AUD]]]");
    });

    it("doubles double quotes in string literals", () => {
        expect(stringLiteral('say "hi"')).toBe('"say ""hi"""');
    });
});

describe("refs", () => {
    const amount = column("Sales Lines", "Amount", "decimal", { format: "#,0.00" });
    const total = measure("Sales Lines", "Total Sales");

    it("renders fully qualified expressions", () => {
        expect(refExpr(amount)).toBe("'Sales Lines'[Amount]");
        expect(refExpr(total)).toBe("[Total Sales]");
    });

    it("labels by displayName, then name", () => {
        expect(refLabel(amount)).toBe("Amount");
        expect(refLabel(measure("T", "x", { displayName: "Revenue" }))).toBe("Revenue");
    });

    it("keys columns by their expression", () => {
        expect(columnKey(amount)).toBe("'Sales Lines'[Amount]");
    });
});

describe("daxLiteral", () => {
    it("renders scalars", () => {
        expect(daxLiteral("NSW")).toBe('"NSW"');
        expect(daxLiteral(42.5)).toBe("42.5");
        expect(daxLiteral(true)).toBe("TRUE");
    });

    it("renders dates from UTC components, adding TIME only when needed", () => {
        expect(daxLiteral(new Date("2026-07-01T00:00:00Z"))).toBe("DATE(2026, 7, 1)");
        expect(daxLiteral(new Date("2026-07-01T13:05:09Z"))).toBe("DATE(2026, 7, 1) + TIME(13, 5, 9)");
    });

    it("rejects values DAX cannot represent", () => {
        expect(() => daxLiteral(Number.NaN)).toThrow("non-finite");
        expect(() => daxLiteral(new Date("nope"))).toThrow("invalid Date");
    });
});
