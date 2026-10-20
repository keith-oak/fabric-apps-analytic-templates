// Generates typed column and measure refs for a semantic model connector.
//
//   npm run model:codegen -- <connector> [--include-hidden] [--out <file>]
//
// Reads INFO.VIEW.* metadata through `npx rayfin connector invoke` and writes
// src/models/<connector>.ts, which `buildModelQuery` / `useModelQuery` consume.

import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { executeQuery } from './visual-input.mjs';

const METADATA_ROW_LIMIT = 50_000;

/** Aliased with SELECTCOLUMNS so the output names do not depend on INFO.VIEW internals. */
export const METADATA_QUERIES = {
    tables: `EVALUATE SELECTCOLUMNS(INFO.VIEW.TABLES(), "name", [Name], "hidden", [IsHidden], "storageMode", [StorageMode], "calcGroupPrecedence", [CalculationGroupPrecedence], "expression", [Expression])`,
    columns: `EVALUATE SELECTCOLUMNS(INFO.VIEW.COLUMNS(), "table", [Table], "name", [Name], "dataType", [DataType], "format", [FormatString], "hidden", [IsHidden], "sortBy", [SortByColumn])`,
    measures: `EVALUATE SELECTCOLUMNS(INFO.VIEW.MEASURES(), "table", [Table], "name", [Name], "dataType", [DataType], "format", [FormatString], "formatDefinition", [FormatStringDefinition], "hidden", [IsHidden])`,
    relationships: `EVALUATE SELECTCOLUMNS(INFO.VIEW.RELATIONSHIPS(), "fromTable", [FromTable], "fromColumn", [FromColumn], "toTable", [ToTable], "toColumn", [ToColumn], "fromCardinality", [FromCardinality], "toCardinality", [ToCardinality], "active", [IsActive], "crossFilter", [CrossFilteringBehavior])`,
};

/** Auto date/time tables Power BI Desktop adds; never useful in an app. */
const AUTO_DATE_TABLE = /^(LocalDateTable|DateTableTemplate)_/;

/** `[name]` or `Table[name]` -> `name`. */
function outputName(name) {
    const match = /\[([^\]]*)\]$/.exec(name);
    return match ? match[1] : name;
}

/** Turns a `{ columns, rows }` query table into objects keyed by output alias. */
export function rowsToRecords(table) {
    const names = table.columns.map((c) => outputName(c.name));
    return table.rows.map((row) => Object.fromEntries(names.map((n, i) => [n, row[i]])));
}

/** Maps the many spellings INFO views and the wire use onto `ModelDataType`. */
export function mapDataType(raw) {
    const value = String(raw ?? '').toLowerCase().replace(/[^a-z0-9]/g, '');
    if (['string', 'text'].includes(value)) return 'string';
    if (['int64', 'wholenumber', 'integer', 'int'].includes(value)) return 'int64';
    if (['double', 'decimalnumber', 'float', 'number'].includes(value)) return 'double';
    if (['decimal', 'currency', 'fixeddecimalnumber'].includes(value)) return 'decimal';
    if (['datetime', 'date', 'datetimezone', 'time'].includes(value)) return 'dateTime';
    if (['boolean', 'truefalse', 'bool'].includes(value)) return 'boolean';
    if (value === 'binary') return 'binary';
    return 'unknown';
}

const isHidden = (v) => v === true || v === 'true' || v === 'True';
const text = (v) => (typeof v === 'string' && v.length > 0 ? v : undefined);

/**
 * A measure's display format. Models often leave `FormatString` blank and keep
 * the format in `FormatStringDefinition`, a DAX expression; a plain string
 * literal there (`"#,##0"`) is a static format, anything else is dynamic.
 */
export function measureFormat(format, definition) {
    if (text(format)) return { format };
    const def = text(definition)?.trim();
    if (!def) return {};
    const literal = /^"((?:[^"]|"")*)"$/.exec(def);
    return literal ? { format: literal[1].replaceAll('""', '"') } : { dynamicFormat: true };
}

/** Field parameter tables are built with NAMEOF(); grouping by them in a query does not switch fields. */
const isFieldParameter = (t) => /\bNAMEOF\s*\(/i.test(String(t.expression ?? ''));
const isCalculationGroup = (t) => t.calcGroupPrecedence !== null && t.calcGroupPrecedence !== undefined;

/**
 * Builds the model description from raw INFO.VIEW records.
 *
 * Hidden tables, columns and measures are dropped unless `includeHidden`, except
 * hidden columns another kept column sorts by. Auto date tables, row-number
 * columns and field parameter tables are always dropped (listed in `excluded`).
 */
export function buildModel({ tables, columns, measures, relationships }, { includeHidden = false } = {}) {
    const keep = (r) => includeHidden || !isHidden(r.hidden);
    const excluded = [];
    const tableInfo = new Map();
    for (const t of tables) {
        if (AUTO_DATE_TABLE.test(t.name) || !keep(t)) continue;
        if (isFieldParameter(t)) {
            excluded.push({ name: t.name, reason: 'field parameter (does not switch fields in a DAX query)' });
            continue;
        }
        tableInfo.set(t.name, {
            storageMode: text(t.storageMode) ?? 'unknown',
            kind: isCalculationGroup(t) ? 'calculationGroup' : 'regular',
        });
    }

    const model = new Map();
    const fieldsOf = (table) => {
        if (!model.has(table)) model.set(table, new Map());
        return model.get(table);
    };
    const columnRecord = (c) => ({
        kind: 'column',
        name: c.name,
        dataType: mapDataType(c.dataType),
        format: text(c.format),
        sortBy: text(c.sortBy) && c.sortBy !== c.name ? c.sortBy : undefined,
    });

    const candidates = columns.filter((c) => tableInfo.has(c.table) && !/^RowNumber-/.test(c.name));
    const kept = candidates.filter(keep);
    const sortTargets = new Set(kept.filter((c) => text(c.sortBy)).map((c) => `${c.table}\u0000${c.sortBy}`));
    for (const c of candidates) {
        if (keep(c) || sortTargets.has(`${c.table}\u0000${c.name}`)) {
            fieldsOf(c.table).set(c.name, columnRecord(c));
        }
    }
    for (const m of measures) {
        if (!tableInfo.has(m.table) || !keep(m)) continue;
        fieldsOf(m.table).set(m.name, {
            kind: 'measure',
            name: m.name,
            dataType: mapDataType(m.dataType),
            ...measureFormat(m.format, m.formatDefinition),
        });
    }

    const sortedTables = [...model.keys()].sort((a, b) => a.localeCompare(b));
    return {
        tables: sortedTables.map((name) => ({
            name,
            ...tableInfo.get(name),
            fields: [...model.get(name).values()].sort((a, b) =>
                a.kind === b.kind ? a.name.localeCompare(b.name) : a.kind === 'column' ? -1 : 1),
        })),
        relationships: relationships
            .filter((r) => tableInfo.has(r.fromTable) && tableInfo.has(r.toTable))
            .map((r) => ({
                from: `${r.fromTable}[${r.fromColumn}]`,
                to: `${r.toTable}[${r.toColumn}]`,
                cardinality: `${String(r.fromCardinality ?? '').toLowerCase()}-to-${String(r.toCardinality ?? '').toLowerCase()}`,
                active: !(r.active === false || r.active === 'false' || r.active === 'False'),
                crossFilter: String(r.crossFilter ?? ''),
            }))
            .sort((a, b) => a.from.localeCompare(b.from) || a.to.localeCompare(b.to)),
        excluded: excluded.sort((a, b) => a.name.localeCompare(b.name)),
    };
}

/** Connector name -> identifier stem: `sales-model` -> `salesModel` (exported as `salesModelModel`). */
export function identifierFor(connection) {
    const parts = connection.split(/[^A-Za-z0-9]+/).filter(Boolean);
    const camel = parts
        .map((p, i) => (i === 0 ? p.charAt(0).toLowerCase() + p.slice(1) : p.charAt(0).toUpperCase() + p.slice(1)))
        .join('');
    const safe = camel.length > 0 ? camel : 'semantic';
    return /^[0-9]/.test(safe) ? `m${safe}` : safe;
}

const q = (s) => JSON.stringify(s);

function renderOptions(field) {
    const entries = [
        field.format !== undefined ? `format: ${q(field.format)}` : undefined,
        field.sortBy !== undefined ? `sortBy: ${q(field.sortBy)}` : undefined,
        field.kind === 'measure' && field.dataType !== 'unknown' ? `dataType: ${q(field.dataType)}` : undefined,
        field.dynamicFormat ? 'dynamicFormat: true' : undefined,
    ].filter(Boolean);
    return entries.length > 0 ? `, { ${entries.join(', ')} }` : '';
}

/** Renders src/models/<connector>.ts. Output is deterministic so regeneration diffs cleanly. */
export function renderModelModule(connection, model) {
    const lines = [
        `// Generated by \`npm run model:codegen -- ${connection}\`. Do not edit; re-run after the model changes.`,
        ...(model.excluded ?? []).map((e) => `// Excluded table ${q(e.name)}: ${e.reason}.`),
        'import { column, measure } from "@/lib/dax";',
        '',
        `export const ${identifierFor(connection)}Model = {`,
        `    connection: ${q(connection)},`,
        '    tables: {',
    ];
    for (const table of model.tables) {
        if (table.kind === 'calculationGroup') {
            lines.push('        // Calculation group: filter its name column with op "in" to apply calculation items.');
        }
        lines.push(`        ${q(table.name)}: {`);
        for (const f of table.fields) {
            const call = f.kind === 'column'
                ? `column(${q(table.name)}, ${q(f.name)}, ${q(f.dataType)}${renderOptions(f)})`
                : `measure(${q(table.name)}, ${q(f.name)}${renderOptions(f)})`;
            lines.push(`            ${q(f.name)}: ${call},`);
        }
        lines.push('        },');
    }
    lines.push('    },', '    /** Storage mode per table; DirectQuery tables query the source on every request. */', '    tableInfo: {');
    for (const table of model.tables) {
        lines.push(`        ${q(table.name)}: { storageMode: ${q(table.storageMode ?? 'unknown')}, kind: ${q(table.kind ?? 'regular')} },`);
    }
    lines.push('    },', '    relationships: [');
    for (const r of model.relationships) {
        lines.push(`        { from: ${q(r.from)}, to: ${q(r.to)}, cardinality: ${q(r.cardinality)}, active: ${r.active}, crossFilter: ${q(r.crossFilter)} },`);
    }
    lines.push('    ],', '} as const;', '');
    return lines.join('\n');
}

export function parseArgs(args) {
    const options = { connection: undefined, includeHidden: false, out: undefined };
    for (let i = 0; i < args.length; i += 1) {
        const arg = args[i];
        if (arg === '--include-hidden') options.includeHidden = true;
        else if (arg === '--out') options.out = args[++i];
        else if (arg.startsWith('--')) throw new Error(`Unknown option ${arg}.`);
        else if (options.connection === undefined) options.connection = arg;
        else throw new Error(`Unexpected argument ${arg}.`);
    }
    if (!options.connection || !/^[A-Za-z0-9_-]+$/.test(options.connection)) {
        throw new Error('Usage: npm run model:codegen -- <connector> [--include-hidden] [--out <file>]');
    }
    return options;
}

export async function main(args = process.argv.slice(2), projectRoot = process.cwd()) {
    const options = parseArgs(args);
    const records = {};
    for (const [key, query] of Object.entries(METADATA_QUERIES)) {
        const table = await executeQuery(projectRoot, options.connection, query, {
            rowLimit: METADATA_ROW_LIMIT,
            allowEmpty: true,
        });
        records[key] = rowsToRecords(table);
    }
    const model = buildModel(records, options);
    const outPath = resolve(projectRoot, options.out ?? `src/models/${options.connection}.ts`);
    await mkdir(dirname(outPath), { recursive: true });
    await writeFile(outPath, renderModelModule(options.connection, model), 'utf8');

    const fieldCount = model.tables.reduce((n, t) => n + t.fields.length, 0);
    console.log(`✓ ${model.tables.length} tables, ${fieldCount} fields, ${model.relationships.length} relationships -> ${outPath}`);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
    main().catch((error) => {
        console.error(`✗ ${error instanceof Error ? error.message : String(error)}`);
        process.exitCode = 1;
    });
}
