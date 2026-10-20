// Checks that a semantic model connector is usable before building on it.
//
//   npm run model:doctor -- <connector>
//
// Runs a trivial query, then the metadata probe codegen needs, and turns the
// usual failures (sign-in, workspace access, Build permission, paused
// capacity) into a specific fix instead of a raw service error.

import { pathToFileURL } from 'node:url';
import { executeQuery } from './visual-input.mjs';
import { rowsToRecords } from './model-codegen.mjs';

export const CHECKS = [
    {
        name: 'Query access',
        query: 'EVALUATE ROW("ok", 1)',
    },
    {
        name: 'Metadata (INFO.VIEW)',
        query: 'EVALUATE ROW("tables", COUNTROWS(INFO.VIEW.TABLES()), "columns", COUNTROWS(INFO.VIEW.COLUMNS()), "measures", COUNTROWS(INFO.VIEW.MEASURES()), "relationships", COUNTROWS(INFO.VIEW.RELATIONSHIPS()))',
    },
    {
        name: 'Storage modes',
        // DirectQuery tables hit the source on every query; Direct Lake can fall back to DirectQuery.
        query: 'EVALUATE GROUPBY(SELECTCOLUMNS(INFO.VIEW.TABLES(), "storageMode", [StorageMode]), [storageMode], "tables", COUNTX(CURRENTGROUP(), 1))',
        rows: 20,
    },
    {
        name: 'Inactive relationships',
        // Only usable through USERELATIONSHIP inside a measure; the query builder cannot select them.
        query: 'EVALUATE ROW("inactive", COUNTROWS(FILTER(INFO.VIEW.RELATIONSHIPS(), NOT [IsActive])))',
    },
];

const DIAGNOSES = [
    {
        test: /execute ?queries.*(disabled|not (enabled|allowed))|tenant setting|FeatureNotAvailable/i,
        cause: 'The tenant setting "Dataset Execute Queries REST API" is off.',
        fix: 'A Fabric admin enables it under Admin portal > Tenant settings > Integration settings.',
    },
    {
        test: /authentication is required|rayfin login|token.*expired|interaction_required/i,
        cause: 'Not signed in, or the Rayfin token expired.',
        fix: 'Run `npx rayfin login`, then `npx rayfin login status`.',
    },
    {
        test: /unknown connector|not (declared|configured|found).*connector|no connectors configured/i,
        cause: 'The connector is not declared in rayfin/rayfin.yml.',
        fix: 'Add it with `npx rayfin connector add --type fabric-semanticmodel ...`; list with `npx rayfin connector list`.',
    },
    {
        test: /GroupNotAccessible/i,
        cause: 'No access to the workspace that holds the model (sign-in is fine).',
        fix: 'Ask a workspace admin for Viewer or higher on that workspace, or share the model with Build permission.',
    },
    {
        test: /PowerBINotAuthorized|not authori[sz]ed|Unauthorized|\b403\b|Build permission/i,
        cause: 'Signed in, but without Build permission on the semantic model.',
        fix: 'Grant Build on the model (Manage permissions) or Contributor on its workspace.',
    },
    {
        test: /capacity|CapacityNotActive|paused|suspended/i,
        cause: 'The workspace capacity is paused or unavailable.',
        fix: 'Resume the Fabric capacity (or move the workspace to an active one) and retry.',
    },
    {
        test: /INFO\.|permission.*metadata|DMV/i,
        cause: 'Queries run, but INFO.VIEW metadata is blocked for this identity.',
        fix: 'Codegen needs INFO.VIEW access; ask for Build/Write on the model, or hand-write refs with column()/measure().',
    },
    {
        test: /timed out|ENOTFOUND|ECONNRESET|network/i,
        cause: 'The request did not reach the service.',
        fix: 'Check connectivity and retry.',
    },
];

/** Picks the first matching diagnosis for an error message. */
export function diagnose(message) {
    return DIAGNOSES.find((d) => d.test.test(message))
        ?? { cause: 'Unrecognised failure.', fix: 'Re-run with `npx rayfin connector invoke ... --verbose` and read the service message.' };
}

export async function main(args = process.argv.slice(2), projectRoot = process.cwd()) {
    const connection = args[0];
    if (!connection || !/^[A-Za-z0-9_-]+$/.test(connection)) {
        throw new Error('Usage: npm run model:doctor -- <connector>');
    }

    let failed = false;
    for (const check of CHECKS) {
        try {
            const table = await executeQuery(projectRoot, connection, check.query, { rowLimit: check.rows ?? 1 });
            const records = rowsToRecords(table);
            console.log(`✓ ${check.name}  ${records.map((r) => JSON.stringify(r)).join(' ')}`);
        } catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            const { cause, fix } = diagnose(message);
            console.log(`✗ ${check.name}\n    ${cause}\n    Fix: ${fix}\n    (${message})`);
            failed = true;
            break;
        }
    }
    if (failed) {
        process.exitCode = 1;
    } else {
        console.log(`Ready: run \`npm run model:codegen -- ${connection}\`.`);
    }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
    main().catch((error) => {
        console.error(`✗ ${error instanceof Error ? error.message : String(error)}`);
        process.exitCode = 1;
    });
}
