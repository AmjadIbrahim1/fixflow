import request from 'supertest';

import type { InMemoryEmailQueue } from '../../src/lib/email-queue.js';
import type { Express } from 'express';

/** The cookie-carrying supertest agent `request.agent()` returns. */
export type TestAgent = ReturnType<typeof request.agent>;

/**
 * Account and tenant plumbing shared by the integration suites.
 *
 * Signing up is four HTTP calls (register → read the emailed link → verify →
 * login), and every suite that needs "somebody who can act in a tenant" was
 * writing them again. Three copies of a flow is where a product's tests start
 * disagreeing about what "signed in" means — one suite forgetting the verify step
 * would test a path no real user has.
 *
 * Errors are thrown rather than asserted: a helper that silently returns a failed
 * agent turns the *next* assertion into a misleading one, and the failure should
 * name the step that broke.
 */
export interface TenantFlow {
  /** Register, verify from the queue, sign in. Returns a cookie-carrying agent. */
  signIn(email: string): Promise<TestAgent>;
  /** Create a tenant as `agent`, who becomes its `org_admin`. */
  createTenant(agent: TestAgent, slug: string): Promise<string>;
  /** The caller's own membership id in the tenant they belong to. */
  getMembershipId(agent: TestAgent): Promise<string>;
  /**
   * A resident of `organizationId`: a second account that asks to join and is
   * approved with the default (permissionless) role.
   */
  addResident(
    adminAgent: TestAgent,
    organizationId: string,
    email: string,
  ): Promise<{ agent: TestAgent; membershipId: string }>;
}

const PASSWORD = 'correct horse battery';

export function createTenantFlow(app: Express, emailQueue: InMemoryEmailQueue): TenantFlow {
  async function signIn(email: string): Promise<TestAgent> {
    const registered = await request(app)
      .post('/api/v1/auth/register')
      .send({ name: `User ${email}`, email, password: PASSWORD, locale: 'en' });
    if (registered.status !== 201) {
      throw new Error(`signIn(${email}): register answered ${registered.status}`);
    }

    // Only the token's hash is stored, so the link is read from the queue the
    // service actually wrote to — the same way a person reads their inbox.
    const [message] = emailQueue.ofTemplate('verify-email').slice(-1);
    const verifyUrl = message?.data['verifyUrl'];
    if (typeof verifyUrl !== 'string') {
      throw new Error(`signIn(${email}): no verification email was queued`);
    }

    const verified = await request(app)
      .post('/api/v1/auth/verify-email')
      .send({ token: new URL(verifyUrl).searchParams.get('token') });
    if (verified.status !== 200) {
      throw new Error(`signIn(${email}): verify answered ${verified.status}`);
    }

    const agent = request.agent(app);
    const login = await agent.post('/api/v1/auth/login').send({ email, password: PASSWORD });
    if (login.status !== 200) {
      throw new Error(`signIn(${email}): login answered ${login.status}`);
    }
    return agent;
  }

  async function createTenant(agent: TestAgent, slug: string): Promise<string> {
    const created = await agent.post('/api/v1/organizations').send({ name: `Org ${slug}`, slug });
    const id = created.body?.organization?.id;
    if (created.status !== 201 || typeof id !== 'string') {
      throw new Error(`createTenant(${slug}): answered ${created.status}`);
    }
    return id;
  }

  async function getMembershipId(agent: TestAgent): Promise<string> {
    const me = await agent.get('/api/v1/memberships/me');
    const id = me.body?.data?.membershipId;
    if (typeof id !== 'string') {
      throw new Error(`getMembershipId: answered ${me.status} without a membership`);
    }
    return id;
  }

  async function addResident(
    adminAgent: TestAgent,
    organizationId: string,
    email: string,
  ): Promise<{ agent: TestAgent; membershipId: string }> {
    const agent = await signIn(email);
    const joined = await agent.post('/api/v1/memberships/join').send({ organizationId });
    if (joined.status !== 202) {
      throw new Error(`addResident(${email}): join answered ${joined.status}`);
    }
    const membershipId = await getMembershipId(agent);

    const approved = await adminAgent
      .post(`/api/v1/organizations/${organizationId}/members/${membershipId}/approve`)
      .send({});
    if (approved.status !== 200) {
      throw new Error(`addResident(${email}): approve answered ${approved.status}`);
    }
    return { agent, membershipId };
  }

  return { signIn, createTenant, getMembershipId, addResident };
}
