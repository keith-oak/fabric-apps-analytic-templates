import { describe, expect, it } from 'vitest';
import {
    buildModel,
    identifierFor,
    measureFormat,
    mapDataType,
    parseArgs,
    renderModelModule,
    rowsToRecords,
} from './model-codegen.mjs';

// Shaped like the executeQuery results for METADATA_QUERIES: aliased output columns, row-major values.
const tables = rowsToRecords({
    columns: [{ name: '[name]' }, { name: '[hidden]' }],
    rows: [['Sales', false], ['Customer', false], ['LocalDateTable_1a2b', true], ['Staging', true], ['Date', false]],
});
const columns = rowsToRecords({
    columns: [{ name: '[table]' }, { name: '[name]' }, { name: '[dataType]' }, { name: '[format]' }, { name: '[hidden]' }],
    rows: [
        ['Sales', 'Amount', 'Decimal', '#,0.00', false],
        ['Sales', 'CustomerKey', 'Int64', '0', true],
        ['Sales', 'RowNumber-2662979B-1795-4F74-8F37-6A1BA8059B61', 'Int64', '', true],
        ['Customer', 'State', 'String', '', false],
        ['Customer', 'CustomerKey', 'Int64', '0', false],
        ['Date', 'Date', 'DateTime', 'dd/mm/yyyy', false],
        ['Staging', 'Raw', 'String', '', false],
    ],
});
const measures = rowsToRecords({
    columns: [{ name: '[table]' }, { name: '[name]' }, { name: '[format]' }, { name: '[hidden]' }],
    rows: [
        ['Sales', 'Total Sales', '\\$#,0', false],
        ['Sales', 'Debug Count', '', true],
    ],
});
const relationships = rowsToRecords({
    columns: ['fromTable', 'fromColumn', 'toTable', 'toColumn', 'fromCardinality', 'toCardinality', 'active', 'crossFilter']
        .map((n) => ({ name: `[${n}]` })),
    rows: [
        ['Sales', 'CustomerKey', 'Customer', 'CustomerKey', 'Many', 'One', true, 'OneDirection'],
        ['Sales', 'Date', 'LocalDateTable_1a2b', 'Date', 'Many', 'One', true, 'OneDirection'],
    ],
});

describe('rowsToRecords', () => {
    it('keys values by the bracketed output name', () => {
        expect(rowsToRecords({ columns: [{ name: 'T[a]' }, { name: '[b]' }], rows: [[1, 2]] })).toEqual([{ a: 1, b: 2 }]);
    });
});

describe('mapDataType', () => {
    it.each([
        ['String', 'string'], ['Text', 'string'], ['Int64', 'int64'], ['Whole Number', 'int64'],
        ['Double', 'double'], ['Number', 'double'], ['Integer', 'int64'], ['Date', 'dateTime'], ['Decimal', 'decimal'], ['Fixed Decimal Number', 'decimal'],
        ['DateTime', 'dateTime'], ['Date/Time', 'dateTime'], ['Boolean', 'boolean'], ['Variant', 'unknown'],
    ])('%s -> %s', (raw, expected) => {
        expect(mapDataType(raw)).toBe(expected);
    });
});

describe('buildModel', () => {
    const model = buildModel({ tables, columns, measures, relationships });

    it('drops hidden, auto-date, and row-number fields and sorts tables and fields', () => {
        expect(model.tables.map((t) => t.name)).toEqual(['Customer', 'Date', 'Sales']);
        expect(model.tables[2].fields).toEqual([
            { kind: 'column', name: 'Amount', dataType: 'decimal', format: '#,0.00' },
            { kind: 'measure', name: 'Total Sales', dataType: 'unknown', format: '\\$#,0' },
        ]);
    });

    it('keeps only relationships between visible tables', () => {
        expect(model.relationships).toEqual([{
            from: 'Sales[CustomerKey]',
            to: 'Customer[CustomerKey]',
            cardinality: 'many-to-one',
            active: true,
            crossFilter: 'OneDirection',
        }]);
    });

    it('includes hidden objects on request', () => {
        const all = buildModel({ tables, columns, measures, relationships }, { includeHidden: true });
        expect(all.tables.map((t) => t.name)).toEqual(['Customer', 'Date', 'Sales', 'Staging']);
        expect(all.tables[2].fields.map((f) => f.name)).toEqual(['Amount', 'CustomerKey', 'Debug Count', 'Total Sales']);
    });
});

describe('measureFormat', () => {
    it('prefers FormatString, then a literal FormatStringDefinition, else flags dynamic', () => {
        expect(measureFormat('0.0%', '"#,##0"')).toEqual({ format: '0.0%' });
        expect(measureFormat(null, '"#,##0"')).toEqual({ format: '#,##0' });
        expect(measureFormat(null, '"\\$#,0 ""AUD"""')).toEqual({ format: '\\$#,0 "AUD"' });
        expect(measureFormat(null, 'IF([Units] > 1000, "#,0,K", "#,0")')).toEqual({ dynamicFormat: true });
        expect(measureFormat(null, null)).toEqual({});
    });
});

describe('buildModel with live-shaped metadata', () => {
    // Values shaped as a production model returned them: sort-by month columns, Integer/Number types.
    const live = {
        tables: [
            { name: 'Date', hidden: false, storageMode: 'Direct Lake', calcGroupPrecedence: null, expression: null },
            { name: '_Measures', hidden: false, storageMode: 'Import', calcGroupPrecedence: null, expression: null },
            { name: 'Time Intelligence', hidden: false, storageMode: 'Import', calcGroupPrecedence: 10, expression: null },
            { name: 'Metric Picker', hidden: false, storageMode: 'Import', calcGroupPrecedence: null,
                expression: '{ ("Revenue", NAMEOF([Revenue]), 0) }' },
        ],
        columns: [
            { table: 'Date', name: 'MonthLabel', dataType: 'Text', format: null, hidden: false, sortBy: 'MonthNum' },
            { table: 'Date', name: 'MonthNum', dataType: 'Integer', format: '0', hidden: true, sortBy: null },
            { table: 'Date', name: 'DateKey', dataType: 'Integer', format: '0', hidden: true, sortBy: null },
            { table: 'Time Intelligence', name: 'Calc', dataType: 'Text', format: null, hidden: false, sortBy: 'Ordinal' },
            { table: 'Time Intelligence', name: 'Ordinal', dataType: 'Integer', format: null, hidden: true, sortBy: null },
            { table: 'Metric Picker', name: 'Metric', dataType: 'Text', format: null, hidden: false, sortBy: null },
        ],
        measures: [
            { table: '_Measures', name: 'Hours', dataType: 'Number', format: null, formatDefinition: '"#,##0.0"', hidden: false },
            { table: '_Measures', name: 'Entries', dataType: 'Integer', format: null, formatDefinition: '"#,##0"', hidden: false },
        ],
        relationships: [],
    };
    const model = buildModel(live);

    it('keeps hidden sort-by targets and drops other hidden columns', () => {
        const date = model.tables.find((t) => t.name === 'Date');
        expect(date.fields).toEqual([
            { kind: 'column', name: 'MonthLabel', dataType: 'string', sortBy: 'MonthNum' },
            { kind: 'column', name: 'MonthNum', dataType: 'int64', format: '0' },
        ]);
    });

    it('records measure types and formats from FormatStringDefinition', () => {
        expect(model.tables.find((t) => t.name === '_Measures').fields).toEqual([
            { kind: 'measure', name: 'Entries', dataType: 'int64', format: '#,##0' },
            { kind: 'measure', name: 'Hours', dataType: 'double', format: '#,##0.0' },
        ]);
    });

    it('marks calculation groups, excludes field parameters, and records storage modes', () => {
        expect(model.tables.map((t) => [t.name, t.kind, t.storageMode])).toEqual([
            ['_Measures', 'regular', 'Import'],
            ['Date', 'regular', 'Direct Lake'],
            ['Time Intelligence', 'calculationGroup', 'Import'],
        ]);
        expect(model.excluded).toEqual([{ name: 'Metric Picker', reason: expect.stringContaining('field parameter') }]);
    });

    it('renders the new options, notes and table info', () => {
        const source = renderModelModule('sales', model);
        expect(source).toContain('// Excluded table "Metric Picker": field parameter');
        expect(source).toContain('"MonthLabel": column("Date", "MonthLabel", "string", { sortBy: "MonthNum" }),');
        expect(source).toContain('"Hours": measure("_Measures", "Hours", { format: "#,##0.0", dataType: "double" }),');
        expect(source).toContain('// Calculation group: filter its name column');
        expect(source).toContain('"Time Intelligence": { storageMode: "Import", kind: "calculationGroup" },');
    });
});

describe('renderModelModule', () => {
    it('renders a typed, deterministic module', () => {
        const source = renderModelModule('sales-model', buildModel({ tables, columns, measures, relationships }));
        expect(source).toContain('export const salesModelModel = {');
        expect(source).toContain('connection: "sales-model",');
        expect(source).toContain('"Amount": column("Sales", "Amount", "decimal", { format: "#,0.00" }),');
        expect(source).toContain('"Total Sales": measure("Sales", "Total Sales", { format: "\\\\$#,0" }),');
        expect(source).toContain('"State": column("Customer", "State", "string"),');
        expect(source).toContain('{ from: "Sales[CustomerKey]", to: "Customer[CustomerKey]", cardinality: "many-to-one", active: true, crossFilter: "OneDirection" },');
        expect(source.trimEnd().endsWith('} as const;')).toBe(true);
    });
});

describe('identifierFor', () => {
    it('makes a valid identifier stem', () => {
        expect(identifierFor('sales')).toBe('sales');
        expect(identifierFor('Ops-Financials_v2')).toBe('opsFinancialsV2');
        expect(identifierFor('2026-model')).toBe('m2026Model');
    });
});

describe('parseArgs', () => {
    it('parses the connector and options', () => {
        expect(parseArgs(['sales', '--include-hidden', '--out', 'x.ts']))
            .toEqual({ connection: 'sales', includeHidden: true, out: 'x.ts' });
    });

    it('rejects missing or unsafe connector names and unknown options', () => {
        expect(() => parseArgs([])).toThrow('Usage');
        expect(() => parseArgs(['sales;rm -rf'])).toThrow('Usage');
        expect(() => parseArgs(['sales', '--nope'])).toThrow('Unknown option');
    });
});
