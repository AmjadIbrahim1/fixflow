import { describe, expect, it } from 'vitest';

import { assertDiscoveryRole, discoveryRoleProblem } from './discovery-role.js';

import type { Database } from '@fixflow/db';

function fakeDatabase(rows: unknown[]): Database {
  return { execute: async () => ({ rows }) } as unknown as Database;
}

describe('discovery role check', () => {
  it('accepts a superuser, which is what a laptop owner connection is', () => {
    expect(
      discoveryRoleProblem({ role: 'fixflow_owner', superuser: true, bypassesRls: false }),
    ).toBeNull();
  });

  it('accepts the production discovery role', () => {
    expect(
      discoveryRoleProblem({ role: 'fixflow_discovery', superuser: false, bypassesRls: true }),
    ).toBeNull();
  });

  it('names the silent-sweep failure when neither privilege is present', () => {
    const problem = discoveryRoleProblem({
      role: 'fixflow_discovery',
      superuser: false,
      bypassesRls: false,
    });
    expect(problem).toContain('fixflow_discovery');
    expect(problem).toContain('DATABASE_URL_DISCOVERY');
    expect(problem).toContain('silently');
  });

  it('reads the attributes from the live connection and rejects a NOBYPASSRLS role', async () => {
    const accepted = await assertDiscoveryRole(
      fakeDatabase([{ role: 'fixflow_discovery', superuser: false, bypassesRls: true }]),
    );
    expect(accepted.role).toBe('fixflow_discovery');

    await expect(
      assertDiscoveryRole(
        fakeDatabase([{ role: 'fixflow_app', superuser: false, bypassesRls: false }]),
      ),
    ).rejects.toThrow(/DATABASE_URL_DISCOVERY/);
  });

  it('fails when pg_roles returned nothing at all', async () => {
    await expect(assertDiscoveryRole(fakeDatabase([]))).rejects.toThrow(/pg_roles/);
  });
});
