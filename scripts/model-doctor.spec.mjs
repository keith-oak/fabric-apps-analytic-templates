import { describe, expect, it } from 'vitest';
import { diagnose } from './model-doctor.mjs';

describe('diagnose', () => {
    it.each([
        ['❌ Authentication is required for search.\n   Run `rayfin login` first.', 'Not signed in'],
        ['Unknown connector "sales". Connectors are declared in rayfin.yml', 'not declared'],
        ['Rayfin connector invoke failed: 401 GroupNotAccessible', 'No access to the workspace'],
        ['Rayfin connector invoke failed: PowerBINotAuthorized', 'without Build permission'],
        ['The capacity for this workspace is paused', 'capacity is paused'],
        ['The Rayfin connector invoke command timed out after 120 seconds.', 'did not reach'],
        ['Dataset Execute Queries REST API is disabled by the tenant setting', 'tenant setting'],
    ])('%s', (message, cause) => {
        expect(diagnose(message).cause).toContain(cause);
    });

    it('falls back to a generic hint', () => {
        expect(diagnose('something odd').cause).toBe('Unrecognised failure.');
    });
});
