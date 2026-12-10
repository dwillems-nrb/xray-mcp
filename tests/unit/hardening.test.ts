import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import nock from 'nock';
import { readFileSync } from 'node:fs';
import { buildClientSchema, parse, validate, GraphQLSchema } from 'graphql';
import { XrayClient, assertIssueKey, assertProjectKey, clampLimit } from '../../src/xray-client.js';

const XRAY = 'https://xray.cloud.getxray.app';

function mockAuth(host = XRAY) {
  nock(host).persist().post('/api/v2/authenticate').reply(200, 'token');
}

describe('Input validation (JQL injection guard)', () => {
  it('accepts well-formed keys', () => {
    expect(assertIssueKey('ABC-123')).toBe('ABC-123');
    expect(assertProjectKey('ABC_2')).toBe('ABC_2');
  });

  it.each([
    "TEST-1' OR project = OTHER ORDER BY created DESC --",
    "TEST-1' OR key = 'OTHER-2",
    'test-1',
    'TEST-0',
    'TEST-PLAN-1',
    '',
    42,
  ])('rejects issue key %j', (value) => {
    expect(() => assertIssueKey(value)).toThrow('Invalid issue key');
  });

  it.each(["TEST' OR project = 'OTHER", 'test', ''])('rejects project key %j', (value) => {
    expect(() => assertProjectKey(value)).toThrow('Invalid project key');
  });

  it('clamps page sizes to the Xray maximum of 100', () => {
    expect(clampLimit(500)).toBe(100);
    expect(clampLimit(0)).toBe(1);
    expect(clampLimit(undefined)).toBe(50);
  });

  describe('client methods', () => {
    let client: XrayClient;
    beforeEach(() => {
      nock.cleanAll();
      nock.disableNetConnect();
      mockAuth();
      client = new XrayClient({ clientId: 'id', clientSecret: 'secret' });
    });
    afterEach(() => nock.enableNetConnect());

    it('never sends a malicious key to Xray, so delete cannot target another test', async () => {
      // No GraphQL interceptor: any request would fail with a network error instead.
      await expect(client.deleteTestCase("TEST-1' OR key = 'OTHER-2")).rejects.toThrow('Invalid test case key');
    });

    it('refuses to act when Xray returns a different key than requested', async () => {
      nock(XRAY)
        .post('/api/v2/graphql')
        .reply(200, { data: { getTests: { total: 1, results: [{ issueId: '1', jira: { key: 'TEST-2' } }] } } });
      await expect(client.deleteTestCase('TEST-1')).rejects.toThrow('Xray returned TEST-2 when TEST-1 was requested');
    });

    it('rejects an invalid project key before building JQL', async () => {
      await expect(client.getTestCasesByProject("A' OR project = 'B")).rejects.toThrow('Invalid project key');
    });
  });
});

describe('Authentication', () => {
  beforeEach(() => {
    nock.cleanAll();
    nock.disableNetConnect();
  });
  afterEach(() => nock.enableNetConnect());

  it('authenticates against the configured regional endpoint', async () => {
    const eu = 'https://eu.xray.cloud.getxray.app';
    mockAuth(eu);
    nock(eu).post('/api/v2/graphql').reply(200, { data: { getTests: { total: 0, results: [] } } });
    const client = new XrayClient({ clientId: 'id', clientSecret: 'secret', baseUrl: `${eu}/api/v2` });
    await expect(client.searchTestCases('project = TEST')).resolves.toBeDefined();
  });

  it('refuses a non-https base URL', () => {
    expect(() => new XrayClient({ clientId: 'id', clientSecret: 'secret', baseUrl: 'http://example.com/api/v2' }))
      .toThrow('must use https');
  });

  it('does not leak the client secret in authentication errors', async () => {
    nock(XRAY).post('/api/v2/authenticate').reply(401, { error: 'bad credentials' });
    const client = new XrayClient({ clientId: 'id', clientSecret: 'super-secret-value' });
    const error = await client.searchTestCases('project = TEST').catch((e) => e);
    expect(error.message).toBe('Authentication failed (401)');
    expect(error.message).not.toContain('super-secret-value');
  });

  it('re-authenticates once when the token is rejected', async () => {
    nock(XRAY).post('/api/v2/authenticate').times(2).reply(200, 'token');
    nock(XRAY)
      .post('/api/v2/graphql').reply(401, { error: 'expired' })
      .post('/api/v2/graphql').reply(200, { data: { getTests: { total: 0, results: [] } } });
    const client = new XrayClient({ clientId: 'id', clientSecret: 'secret' });
    await expect(client.searchTestCases('project = TEST')).resolves.toEqual({ total: 0, results: [] });
  });
});

describe('Key resolution and pagination', () => {
  let client: XrayClient;
  beforeEach(() => {
    nock.cleanAll();
    nock.disableNetConnect();
    mockAuth();
    client = new XrayClient({ clientId: 'id', clientSecret: 'secret' });
  });
  afterEach(() => nock.enableNetConnect());

  it('resolves test keys to issue ids and keeps ids as they are', async () => {
    nock(XRAY)
      .post('/api/v2/graphql', (body) => {
        expect(body.variables.jql).toBe('key in (TEST-1, TEST-3)');
        return true;
      })
      .reply(200, {
        data: { getTests: { results: [
          { issueId: '101', jira: { key: 'TEST-1' } },
          { issueId: '103', jira: { key: 'TEST-3' } },
        ] } },
      });
    await expect(client.resolveTestIssueIds(['TEST-1', '102', 'TEST-3'])).resolves.toEqual(['101', '102', '103']);
  });

  it('reports test keys that do not exist', async () => {
    nock(XRAY).post('/api/v2/graphql').reply(200, { data: { getTests: { results: [] } } });
    await expect(client.resolveTestIssueIds(['TEST-9'])).rejects.toThrow('Tests not found in Xray: TEST-9');
  });

  it('fetches every test run of a large execution', async () => {
    const run = (i: number) => ({ id: `run${i}`, status: { name: 'PASSED' }, test: { issueId: `${i}`, jira: { key: `TEST-${i}` } } });
    const first = Array.from({ length: 100 }, (_, i) => run(i + 1));
    const second = Array.from({ length: 30 }, (_, i) => run(i + 101));
    nock(XRAY)
      .post('/api/v2/graphql', (body) => body.query.includes('getTestExecutions'))
      .reply(200, { data: { getTestExecutions: { total: 1, results: [
        { issueId: '500', jira: { key: 'TEST-500' }, testRuns: { total: 130, results: first } },
      ] } } })
      .post('/api/v2/graphql', (body) => {
        expect(body.variables).toEqual({ issueId: '500', start: 100 });
        return body.query.includes('GetTestExecutionRuns');
      })
      .reply(200, { data: { getTestExecution: { testRuns: { results: second } } } });

    const execution = await client.getTestExecution('TEST-500');
    expect(execution.testRuns.results).toHaveLength(130);
  });
});

describe('GraphQL documents are valid against the Xray Cloud schema', () => {
  const schema: GraphQLSchema = buildClientSchema(
    JSON.parse(readFileSync(new URL('../fixtures/xray-cloud-schema.json', import.meta.url), 'utf8'))
  );
  const seen = new Map<string, string[]>();

  beforeEach(() => {
    nock.cleanAll();
    nock.disableNetConnect();
    mockAuth();
    // Record and validate every GraphQL document; answer with an empty payload.
    nock(XRAY)
      .persist()
      .post('/api/v2/graphql', (body) => {
        const name = /(?:query|mutation)\s+(\w+)/.exec(body.query)?.[1] ?? '?';
        seen.set(name, validate(schema, parse(body.query)).map((e) => e.message));
        return true;
      })
      .reply(200, { data: null });
  });
  afterEach(() => nock.enableNetConnect());

  const calls: Array<[string, (c: XrayClient) => Promise<unknown>]> = [
    ['CreateTest', (c) => c.createTestCase({ projectKey: 'TEST', summary: 's' })],
    ['GetTest', (c) => c.getTestCase('TEST-1')],
    ['SearchTests', (c) => c.searchTestCases('project = TEST')],
    ['ResolveTests', (c) => c.resolveTestIssueIds(['TEST-1'])],
    ['CreateTestExecution', (c) => c.createTestExecution({ projectKey: 'TEST', summary: 's' })],
    ['GetTestExecution', (c) => c.getTestExecution('TEST-1')],
    ['SearchTestExecutions', (c) => c.searchTestExecutions('project = TEST')],
    ['GetStatuses', (c) => c.getTestRunStatuses()],
    ['CreateTestPlan', (c) => c.createTestPlan({ projectKey: 'TEST', summary: 's' })],
    ['GetTestPlan', (c) => c.getTestPlan('TEST-1')],
    ['SearchTestPlans', (c) => c.searchTestPlans('project = TEST')],
    ['AddTestsToTestPlan', (c) => c.addTestsToTestPlan('1', ['2'])],
    ['RemoveTestsFromTestPlan', (c) => c.removeTestsFromTestPlan('1', ['2'])],
    ['CreateTestSet', (c) => c.createTestSet({ projectKey: 'TEST', summary: 's' })],
    ['GetTestSet', (c) => c.getTestSet('TEST-1')],
    ['SearchTestSets', (c) => c.searchTestSets('project = TEST')],
    ['AddTestsToTestSet', (c) => c.addTestsToTestSet('1', ['2'])],
    ['RemoveTestsFromTestSet', (c) => c.removeTestsFromTestSet('1', ['2'])],
  ];

  it.each(calls)('%s', async (name, call) => {
    const client = new XrayClient({ clientId: 'id', clientSecret: 'secret' });
    await call(client).catch(() => undefined); // empty payload: only the request matters here
    expect(seen.has(name), `${name} was not sent`).toBe(true);
    expect(seen.get(name)).toEqual([]);
  });

  it('covers the paginated test-run query and the delete and status mutations', () => {
    const docs = {
      GetTestExecutionRuns: `query GetTestExecutionRuns($issueId: String!, $start: Int!) {
        getTestExecution(issueId: $issueId) { testRuns(limit: 100, start: $start) { results { id executedById } } } }`,
      DeleteTest: 'mutation DeleteTest($issueId: String!) { deleteTest(issueId: $issueId) }',
      UpdateTestRunStatus: 'mutation UpdateTestRunStatus($id: String!, $status: String!) { updateTestRunStatus(id: $id, status: $status) }',
    };
    const src = readFileSync(new URL('../../src/xray-client.ts', import.meta.url), 'utf8');
    for (const [name, doc] of Object.entries(docs)) {
      expect(src, `${name} not found in client`).toContain(name);
      expect(validate(schema, parse(doc)).map((e) => e.message), name).toEqual([]);
    }
  });
});
