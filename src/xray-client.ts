import axios, { AxiosInstance } from 'axios';

export interface XrayConfig {
  clientId: string;
  clientSecret: string;
  /** Base URL of the Xray Cloud API v2. Defaults to the global region. */
  baseUrl?: string;
  /** Optional Jira site URL (e.g. https://acme.atlassian.net), used to build browse links. */
  jiraBaseUrl?: string;
}

export const DEFAULT_XRAY_BASE_URL = 'https://xray.cloud.getxray.app/api/v2';

/** Xray Cloud caps every `limit` argument at 100. */
export const MAX_PAGE_SIZE = 100;

const ISSUE_KEY_PATTERN = /^[A-Z][A-Z0-9_]*-[1-9][0-9]*$/;
const PROJECT_KEY_PATTERN = /^[A-Z][A-Z0-9_]*$/;
const ISSUE_ID_PATTERN = /^[0-9]+$/;

export interface TestCase {
  id?: string;
  key?: string;
  summary: string;
  description?: string;
  testType?: 'Manual' | 'Cucumber' | 'Generic';
  projectKey: string;
  labels?: string[];
  components?: string[];
  priority?: string;
  status?: string;
}

export interface TestCaseResponse {
  id: string;
  key: string;
  self?: string;
}

export interface TestExecution {
  summary: string;
  projectKey: string;
  /** Test issue ids or keys (keys are resolved to ids). */
  testIssueIds?: string[];
  testEnvironments?: string[];
  description?: string;
}

export interface TestExecutionResponse {
  issueId: string;
  key: string;
  testRuns?: TestRun[];
}

export interface TestRun {
  id: string;
  status: {
    name: string;
    description?: string;
  };
  test: {
    issueId: string;
    jira: any;
  };
  startedOn?: string;
  finishedOn?: string;
  executedById?: string;
}

/**
 * Test run status name. Statuses are configurable per Xray instance
 * (e.g. PASSED, FAILED, TO DO, EXECUTING, BLOCKED...), so this is validated
 * at runtime against `getStatuses` rather than with a hard-coded enum.
 */
export type TestRunStatus = string;

export interface TestPlan {
  summary: string;
  projectKey: string;
  /** Test issue ids or keys (keys are resolved to ids). */
  testIssueIds?: string[];
  description?: string;
}

export interface TestPlanResponse {
  issueId: string;
  key: string;
  tests?: any[];
}

export interface TestSet {
  summary: string;
  projectKey: string;
  /** Test issue ids or keys (keys are resolved to ids). */
  testIssueIds?: string[];
  description?: string;
}

export interface TestSetResponse {
  issueId: string;
  key: string;
  tests?: any[];
}

export function assertIssueKey(value: unknown, label = 'issue key'): string {
  if (typeof value !== 'string' || !ISSUE_KEY_PATTERN.test(value)) {
    throw new Error(`Invalid ${label}: ${JSON.stringify(value)} (expected a Jira key such as "PROJ-123")`);
  }
  return value;
}

export function assertProjectKey(value: unknown): string {
  if (typeof value !== 'string' || !PROJECT_KEY_PATTERN.test(value)) {
    throw new Error(`Invalid project key: ${JSON.stringify(value)} (expected e.g. "PROJ")`);
  }
  return value;
}

export function clampLimit(value: unknown, fallback = 50): number {
  const n = typeof value === 'number' && Number.isFinite(value) ? Math.floor(value) : fallback;
  return Math.min(Math.max(n, 1), MAX_PAGE_SIZE);
}

function clampStart(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? Math.floor(value) : 0;
}

const TEST_RUN_FIELDS = `
  id
  status {
    name
    description
  }
  test {
    issueId
    jira(fields: ["key", "summary"])
  }
  startedOn
  finishedOn
  executedById
`;

export class XrayClient {
  private config: XrayConfig & { baseUrl: string };
  private graphqlClient: AxiosInstance;
  private accessToken: string | null = null;
  private tokenExpiry: number = 0;
  private statusNames: Set<string> | null = null;

  constructor(config: XrayConfig) {
    const baseUrl = (config.baseUrl || DEFAULT_XRAY_BASE_URL).replace(/\/+$/, '');
    if (!baseUrl.startsWith('https://')) {
      throw new Error(`XRAY_BASE_URL must use https: ${baseUrl}`);
    }
    this.config = { ...config, baseUrl };

    this.graphqlClient = axios.create({
      baseURL: this.config.baseUrl,
      headers: {
        'Content-Type': 'application/json'
      },
      // Never follow redirects with the bearer token attached.
      maxRedirects: 0,
      timeout: 60_000
    });
  }

  /**
   * Authenticate with Xray Cloud API and get access token
   */
  private async authenticate(): Promise<string> {
    if (this.accessToken && Date.now() < this.tokenExpiry) {
      return this.accessToken;
    }

    try {
      const response = await axios.post<string>(
        `${this.config.baseUrl}/authenticate`,
        {
          client_id: this.config.clientId,
          client_secret: this.config.clientSecret
        },
        {
          headers: {
            'Content-Type': 'application/json'
          },
          maxRedirects: 0,
          timeout: 30_000
        }
      );

      this.accessToken = response.data;
      // Tokens are valid for 24 hours; refresh one hour early.
      this.tokenExpiry = Date.now() + (23 * 60 * 60 * 1000);

      return this.accessToken;
    } catch (error) {
      if (axios.isAxiosError(error)) {
        // Only the status is reported: the request body holds the client secret.
        throw new Error(`Authentication failed (${error.response?.status ?? error.code ?? 'network error'})`);
      }
      throw error;
    }
  }

  /**
   * Make a GraphQL query to Xray API. Retries once with a fresh token on 401.
   */
  private async graphqlRequest<T>(query: string, variables?: any, retried = false): Promise<T> {
    const token = await this.authenticate();

    try {
      const response = await this.graphqlClient.post<{ data: T; errors?: any[] }>(
        '/graphql',
        {
          query,
          variables
        },
        {
          headers: {
            Authorization: `Bearer ${token}`
          }
        }
      );

      if (response.data.errors && response.data.errors.length > 0) {
        throw new Error(`GraphQL errors: ${JSON.stringify(response.data.errors)}`);
      }

      return response.data.data;
    } catch (error) {
      if (axios.isAxiosError(error)) {
        if (error.response?.status === 401 && !retried) {
          this.accessToken = null;
          this.tokenExpiry = 0;
          return this.graphqlRequest<T>(query, variables, true);
        }
        const errorDetails = error.response?.data
          ? JSON.stringify(error.response.data)
          : error.message;
        throw new Error(`GraphQL request failed (${error.response?.status}): ${errorDetails}`);
      }
      throw error;
    }
  }

  // ========================================
  // Reference resolution
  // ========================================

  /**
   * Resolve test references to Xray issue ids. Accepts numeric issue ids
   * (passed through) and Jira keys (resolved with a single JQL query).
   */
  async resolveTestIssueIds(refs: string[]): Promise<string[]> {
    if (!Array.isArray(refs)) {
      throw new Error('testIssueIds must be an array of issue ids or keys');
    }
    const keys = refs.filter((r) => !ISSUE_ID_PATTERN.test(String(r)));
    if (keys.length === 0) {
      return refs.map(String);
    }
    keys.forEach((k) => assertIssueKey(k, 'test key'));
    if (keys.length > MAX_PAGE_SIZE) {
      throw new Error(`Cannot resolve more than ${MAX_PAGE_SIZE} test keys at once`);
    }

    const query = `
      query ResolveTests($jql: String!, $limit: Int!) {
        getTests(jql: $jql, limit: $limit) {
          results {
            issueId
            jira(fields: ["key"])
          }
        }
      }
    `;
    const result = await this.graphqlRequest<{ getTests: any }>(query, {
      jql: `key in (${keys.join(', ')})`,
      limit: MAX_PAGE_SIZE
    });

    const byKey = new Map<string, string>(
      result.getTests.results.map((t: any) => [t.jira.key, t.issueId])
    );
    const missing = keys.filter((k) => !byKey.has(k));
    if (missing.length > 0) {
      throw new Error(`Tests not found in Xray: ${missing.join(', ')}`);
    }
    return refs.map((r) => (ISSUE_ID_PATTERN.test(String(r)) ? String(r) : byKey.get(r)!));
  }

  private async resolveIssueId(ref: string, kind: 'plan' | 'set'): Promise<string> {
    if (ISSUE_ID_PATTERN.test(String(ref))) {
      return String(ref);
    }
    const entity = kind === 'plan' ? await this.getTestPlan(ref) : await this.getTestSet(ref);
    return entity.issueId;
  }

  /** Fetch a single entity by key and check that Xray returned exactly that key. */
  private async getByKey(queryName: string, fields: string, key: string, label: string): Promise<any> {
    assertIssueKey(key, `${label} key`);
    const query = `
      query ${queryName}($jql: String!, $limit: Int!) {
        ${fields}
      }
    `;
    const rootField = fields.trim().split('(')[0];
    const result = await this.graphqlRequest<Record<string, any>>(query, {
      jql: `key = '${key}'`,
      limit: 1
    });
    const page = result[rootField];
    if (!page || page.total === 0 || page.results.length === 0) {
      throw new Error(`${label[0].toUpperCase()}${label.slice(1)} ${key} not found`);
    }
    const entity = page.results[0];
    if (entity.jira?.key && entity.jira.key !== key) {
      throw new Error(`Xray returned ${entity.jira.key} when ${key} was requested`);
    }
    return entity;
  }

  // ========================================
  // Test Case Methods
  // ========================================

  /**
   * Create a new test case using GraphQL mutation
   */
  async createTestCase(testCase: TestCase): Promise<TestCaseResponse> {
    assertProjectKey(testCase.projectKey);
    const mutation = `
      mutation CreateTest($jira: JSON!, $testType: UpdateTestTypeInput, $unstructured: String) {
        createTest(jira: $jira, testType: $testType, unstructured: $unstructured) {
          test {
            issueId
            jira(fields: ["key"])
          }
          warnings
        }
      }
    `;

    const jiraFields: any = {
      fields: {
        project: {
          key: testCase.projectKey
        },
        summary: testCase.summary,
        issuetype: {
          name: 'Test'
        }
      }
    };

    if (testCase.description) {
      jiraFields.fields.description = testCase.description;
    }

    if (testCase.labels && testCase.labels.length > 0) {
      jiraFields.fields.labels = testCase.labels;
    }

    if (testCase.priority) {
      jiraFields.fields.priority = { name: testCase.priority };
    }

    const variables: any = {
      jira: jiraFields
    };

    if (testCase.testType) {
      variables.testType = {
        name: testCase.testType
      };
    }

    // The unstructured definition only exists for Generic tests.
    if (testCase.testType === 'Generic' && testCase.description) {
      variables.unstructured = testCase.description;
    }

    const result = await this.graphqlRequest<{ createTest: any }>(mutation, variables);
    const key = result.createTest.test.jira.key;

    const response: TestCaseResponse = {
      id: result.createTest.test.issueId,
      key
    };
    if (this.config.jiraBaseUrl) {
      response.self = `${this.config.jiraBaseUrl.replace(/\/+$/, '')}/browse/${key}`;
    }
    return response;
  }

  /**
   * Get a test case by key using GraphQL
   */
  async getTestCase(testKey: string): Promise<any> {
    return this.getByKey('GetTest', `
        getTests(jql: $jql, limit: $limit) {
          total
          results {
            issueId
            projectId
            jira(fields: ["key", "summary", "description", "priority", "status", "labels"])
            testType {
              name
              kind
            }
            steps {
              id
              action
              data
              result
            }
            gherkin
            unstructured
          }
        }`, testKey, 'test case');
  }

  /**
   * Delete a test case using GraphQL mutation
   * First retrieves the issueId from the test key, then deletes it
   */
  async deleteTestCase(testKey: string): Promise<void> {
    const test = await this.getTestCase(testKey);

    const mutation = `
      mutation DeleteTest($issueId: String!) {
        deleteTest(issueId: $issueId)
      }
    `;

    await this.graphqlRequest<{ deleteTest: string }>(mutation, { issueId: test.issueId });
  }

  /**
   * Get test cases for a project using GraphQL
   */
  async getTestCasesByProject(projectKey: string, maxResults: number = 50, start: number = 0): Promise<any> {
    assertProjectKey(projectKey);
    return this.searchTestCases(`project = '${projectKey}'`, maxResults, start);
  }

  /**
   * Search test cases using JQL and GraphQL
   */
  async searchTestCases(jql: string, maxResults: number = 50, start: number = 0): Promise<any> {
    const query = `
      query SearchTests($jql: String!, $limit: Int!, $start: Int) {
        getTests(jql: $jql, limit: $limit, start: $start) {
          total
          start
          limit
          results {
            issueId
            projectId
            jira(fields: ["key", "summary", "description", "priority", "status", "labels"])
            testType {
              name
              kind
            }
          }
        }
      }
    `;

    const result = await this.graphqlRequest<{ getTests: any }>(query, {
      jql,
      limit: clampLimit(maxResults),
      start: clampStart(start)
    });
    return result.getTests;
  }

  // ========================================
  // Test Execution Methods
  // ========================================

  /**
   * Create a new test execution using GraphQL mutation
   */
  async createTestExecution(testExecution: TestExecution): Promise<TestExecutionResponse> {
    assertProjectKey(testExecution.projectKey);
    const mutation = `
      mutation CreateTestExecution($jira: JSON!, $testIssueIds: [String], $testEnvironments: [String]) {
        createTestExecution(jira: $jira, testIssueIds: $testIssueIds, testEnvironments: $testEnvironments) {
          testExecution {
            issueId
            jira(fields: ["key", "summary"])
            testRuns(limit: 100) {
              results {
                id
                status {
                  name
                  description
                }
                test {
                  issueId
                  jira(fields: ["key", "summary"])
                }
              }
            }
          }
          warnings
        }
      }
    `;

    const jiraFields: any = {
      fields: {
        project: {
          key: testExecution.projectKey
        },
        summary: testExecution.summary,
        issuetype: {
          name: 'Test Execution'
        }
      }
    };

    if (testExecution.description) {
      jiraFields.fields.description = testExecution.description;
    }

    const variables: any = {
      jira: jiraFields
    };

    if (testExecution.testIssueIds && testExecution.testIssueIds.length > 0) {
      variables.testIssueIds = await this.resolveTestIssueIds(testExecution.testIssueIds);
    }

    if (testExecution.testEnvironments && testExecution.testEnvironments.length > 0) {
      variables.testEnvironments = testExecution.testEnvironments;
    }

    const result = await this.graphqlRequest<{ createTestExecution: any }>(mutation, variables);

    return {
      issueId: result.createTestExecution.testExecution.issueId,
      key: result.createTestExecution.testExecution.jira.key,
      testRuns: result.createTestExecution.testExecution.testRuns.results
    };
  }

  /**
   * Get a test execution by key using GraphQL, with all its test runs
   * (paginated beyond the first 100).
   */
  async getTestExecution(testExecutionKey: string): Promise<any> {
    const execution = await this.getByKey('GetTestExecution', `
        getTestExecutions(jql: $jql, limit: $limit) {
          total
          results {
            issueId
            projectId
            jira(fields: ["key", "summary", "description", "status"])
            testRuns(limit: 100) {
              total
              results {${TEST_RUN_FIELDS}}
            }
          }
        }`, testExecutionKey, 'test execution');

    const runs = execution.testRuns;
    while (runs.results.length < runs.total) {
      const page = await this.graphqlRequest<{ getTestExecution: any }>(`
        query GetTestExecutionRuns($issueId: String!, $start: Int!) {
          getTestExecution(issueId: $issueId) {
            testRuns(limit: 100, start: $start) {
              results {${TEST_RUN_FIELDS}}
            }
          }
        }
      `, { issueId: execution.issueId, start: runs.results.length });
      const more = page.getTestExecution.testRuns.results;
      if (more.length === 0) break;
      runs.results.push(...more);
    }
    return execution;
  }

  /**
   * Get test executions for a project using GraphQL
   */
  async getTestExecutionsByProject(projectKey: string, maxResults: number = 50, start: number = 0): Promise<any> {
    assertProjectKey(projectKey);
    return this.searchTestExecutions(`project = '${projectKey}'`, maxResults, start);
  }

  /**
   * Search test executions using JQL and GraphQL
   */
  async searchTestExecutions(jql: string, maxResults: number = 50, start: number = 0): Promise<any> {
    const query = `
      query SearchTestExecutions($jql: String!, $limit: Int!, $start: Int) {
        getTestExecutions(jql: $jql, limit: $limit, start: $start) {
          total
          start
          limit
          results {
            issueId
            projectId
            jira(fields: ["key", "summary", "description", "status", "created", "updated"])
            testRuns(limit: 100) {
              total
              results {
                id
                status {
                  name
                  description
                }
                test {
                  issueId
                  jira(fields: ["key", "summary"])
                }
              }
            }
          }
        }
      }
    `;

    const result = await this.graphqlRequest<{ getTestExecutions: any }>(query, {
      jql,
      limit: clampLimit(maxResults),
      start: clampStart(start)
    });
    return result.getTestExecutions;
  }

  /**
   * List the test run statuses configured on the Xray instance.
   */
  async getTestRunStatuses(): Promise<Array<{ name: string; description?: string; final: boolean }>> {
    const result = await this.graphqlRequest<{ getStatuses: any[] }>(`
      query GetStatuses {
        getStatuses {
          name
          description
          final
        }
      }
    `);
    this.statusNames = new Set(result.getStatuses.map((s) => s.name));
    return result.getStatuses;
  }

  /**
   * Update the status of a test run using GraphQL mutation.
   * The status is checked against the statuses configured on the instance.
   */
  async updateTestRunStatus(testRunId: string, status: TestRunStatus): Promise<string> {
    if (typeof testRunId !== 'string' || testRunId.trim() === '') {
      throw new Error('testRunId is required');
    }
    if (!this.statusNames) {
      await this.getTestRunStatuses();
    }
    if (!this.statusNames!.has(status)) {
      throw new Error(
        `Unknown test run status ${JSON.stringify(status)}. Allowed: ${[...this.statusNames!].join(', ')}`
      );
    }

    const mutation = `
      mutation UpdateTestRunStatus($id: String!, $status: String!) {
        updateTestRunStatus(id: $id, status: $status)
      }
    `;

    const result = await this.graphqlRequest<{ updateTestRunStatus: string }>(mutation, {
      id: testRunId,
      status
    });
    return result.updateTestRunStatus;
  }

  // ========================================
  // Test Plan Methods
  // ========================================

  /**
   * Create a new test plan using GraphQL mutation
   */
  async createTestPlan(testPlan: TestPlan): Promise<TestPlanResponse> {
    assertProjectKey(testPlan.projectKey);
    const mutation = `
      mutation CreateTestPlan($jira: JSON!, $testIssueIds: [String]) {
        createTestPlan(jira: $jira, testIssueIds: $testIssueIds) {
          testPlan {
            issueId
            jira(fields: ["key", "summary"])
            tests(limit: 100) {
              results {
                issueId
                jira(fields: ["key", "summary"])
              }
            }
          }
          warnings
        }
      }
    `;

    const jiraFields: any = {
      fields: {
        project: {
          key: testPlan.projectKey
        },
        summary: testPlan.summary,
        issuetype: {
          name: 'Test Plan'
        }
      }
    };

    if (testPlan.description) {
      jiraFields.fields.description = testPlan.description;
    }

    const variables: any = {
      jira: jiraFields
    };

    if (testPlan.testIssueIds && testPlan.testIssueIds.length > 0) {
      variables.testIssueIds = await this.resolveTestIssueIds(testPlan.testIssueIds);
    }

    const result = await this.graphqlRequest<{ createTestPlan: any }>(mutation, variables);

    return {
      issueId: result.createTestPlan.testPlan.issueId,
      key: result.createTestPlan.testPlan.jira.key,
      tests: result.createTestPlan.testPlan.tests?.results || []
    };
  }

  /**
   * Get a test plan by key using GraphQL (first 100 tests, with total)
   */
  async getTestPlan(testPlanKey: string): Promise<any> {
    return this.getByKey('GetTestPlan', `
        getTestPlans(jql: $jql, limit: $limit) {
          total
          results {
            issueId
            projectId
            jira(fields: ["key", "summary", "description", "status"])
            tests(limit: 100) {
              total
              results {
                issueId
                jira(fields: ["key", "summary", "status"])
                testType {
                  name
                  kind
                }
              }
            }
          }
        }`, testPlanKey, 'test plan');
  }

  /**
   * Search test plans using JQL and GraphQL
   */
  async searchTestPlans(jql: string, maxResults: number = 50, start: number = 0): Promise<any> {
    const query = `
      query SearchTestPlans($jql: String!, $limit: Int!, $start: Int) {
        getTestPlans(jql: $jql, limit: $limit, start: $start) {
          total
          start
          limit
          results {
            issueId
            projectId
            jira(fields: ["key", "summary", "description", "status", "created", "updated"])
            tests(limit: 10) {
              total
              results {
                issueId
                jira(fields: ["key", "summary"])
              }
            }
          }
        }
      }
    `;

    const result = await this.graphqlRequest<{ getTestPlans: any }>(query, {
      jql,
      limit: clampLimit(maxResults),
      start: clampStart(start)
    });
    return result.getTestPlans;
  }

  /**
   * Get test plans for a project using GraphQL
   */
  async getTestPlansByProject(projectKey: string, maxResults: number = 50, start: number = 0): Promise<any> {
    assertProjectKey(projectKey);
    return this.searchTestPlans(`project = '${projectKey}'`, maxResults, start);
  }

  /**
   * Add tests to a test plan using GraphQL mutation
   */
  async addTestsToTestPlan(testPlanRef: string, testRefs: string[]): Promise<any> {
    const mutation = `
      mutation AddTestsToTestPlan($issueId: String!, $testIssueIds: [String]!) {
        addTestsToTestPlan(issueId: $issueId, testIssueIds: $testIssueIds) {
          addedTests
          warning
        }
      }
    `;

    const result = await this.graphqlRequest<{ addTestsToTestPlan: any }>(mutation, {
      issueId: await this.resolveIssueId(testPlanRef, 'plan'),
      testIssueIds: await this.resolveTestIssueIds(testRefs)
    });
    return result.addTestsToTestPlan;
  }

  /**
   * Remove tests from a test plan using GraphQL mutation (returns a status message)
   */
  async removeTestsFromTestPlan(testPlanRef: string, testRefs: string[]): Promise<string> {
    const mutation = `
      mutation RemoveTestsFromTestPlan($issueId: String!, $testIssueIds: [String]!) {
        removeTestsFromTestPlan(issueId: $issueId, testIssueIds: $testIssueIds)
      }
    `;

    const result = await this.graphqlRequest<{ removeTestsFromTestPlan: string }>(mutation, {
      issueId: await this.resolveIssueId(testPlanRef, 'plan'),
      testIssueIds: await this.resolveTestIssueIds(testRefs)
    });
    return result.removeTestsFromTestPlan;
  }

  // ========================================
  // Test Set Methods
  // ========================================

  /**
   * Create a new test set using GraphQL mutation
   */
  async createTestSet(testSet: TestSet): Promise<TestSetResponse> {
    assertProjectKey(testSet.projectKey);
    const mutation = `
      mutation CreateTestSet($jira: JSON!, $testIssueIds: [String]) {
        createTestSet(jira: $jira, testIssueIds: $testIssueIds) {
          testSet {
            issueId
            jira(fields: ["key", "summary"])
            tests(limit: 100) {
              results {
                issueId
                jira(fields: ["key", "summary"])
              }
            }
          }
          warnings
        }
      }
    `;

    const jiraFields: any = {
      fields: {
        project: {
          key: testSet.projectKey
        },
        summary: testSet.summary,
        issuetype: {
          name: 'Test Set'
        }
      }
    };

    if (testSet.description) {
      jiraFields.fields.description = testSet.description;
    }

    const variables: any = {
      jira: jiraFields
    };

    if (testSet.testIssueIds && testSet.testIssueIds.length > 0) {
      variables.testIssueIds = await this.resolveTestIssueIds(testSet.testIssueIds);
    }

    const result = await this.graphqlRequest<{ createTestSet: any }>(mutation, variables);

    return {
      issueId: result.createTestSet.testSet.issueId,
      key: result.createTestSet.testSet.jira.key,
      tests: result.createTestSet.testSet.tests?.results || []
    };
  }

  /**
   * Get a test set by key using GraphQL (first 100 tests, with total)
   */
  async getTestSet(testSetKey: string): Promise<any> {
    return this.getByKey('GetTestSet', `
        getTestSets(jql: $jql, limit: $limit) {
          total
          results {
            issueId
            projectId
            jira(fields: ["key", "summary", "description", "status"])
            tests(limit: 100) {
              total
              results {
                issueId
                jira(fields: ["key", "summary", "status"])
                testType {
                  name
                  kind
                }
              }
            }
          }
        }`, testSetKey, 'test set');
  }

  /**
   * Search test sets using JQL and GraphQL
   */
  async searchTestSets(jql: string, maxResults: number = 50, start: number = 0): Promise<any> {
    const query = `
      query SearchTestSets($jql: String!, $limit: Int!, $start: Int) {
        getTestSets(jql: $jql, limit: $limit, start: $start) {
          total
          start
          limit
          results {
            issueId
            projectId
            jira(fields: ["key", "summary", "description", "status", "created", "updated"])
            tests(limit: 10) {
              total
              results {
                issueId
                jira(fields: ["key", "summary"])
              }
            }
          }
        }
      }
    `;

    const result = await this.graphqlRequest<{ getTestSets: any }>(query, {
      jql,
      limit: clampLimit(maxResults),
      start: clampStart(start)
    });
    return result.getTestSets;
  }

  /**
   * Get test sets for a project using GraphQL
   */
  async getTestSetsByProject(projectKey: string, maxResults: number = 50, start: number = 0): Promise<any> {
    assertProjectKey(projectKey);
    return this.searchTestSets(`project = '${projectKey}'`, maxResults, start);
  }

  /**
   * Add tests to a test set using GraphQL mutation
   */
  async addTestsToTestSet(testSetRef: string, testRefs: string[]): Promise<any> {
    const mutation = `
      mutation AddTestsToTestSet($issueId: String!, $testIssueIds: [String]!) {
        addTestsToTestSet(issueId: $issueId, testIssueIds: $testIssueIds) {
          addedTests
          warning
        }
      }
    `;

    const result = await this.graphqlRequest<{ addTestsToTestSet: any }>(mutation, {
      issueId: await this.resolveIssueId(testSetRef, 'set'),
      testIssueIds: await this.resolveTestIssueIds(testRefs)
    });
    return result.addTestsToTestSet;
  }

  /**
   * Remove tests from a test set using GraphQL mutation (returns a status message)
   */
  async removeTestsFromTestSet(testSetRef: string, testRefs: string[]): Promise<string> {
    const mutation = `
      mutation RemoveTestsFromTestSet($issueId: String!, $testIssueIds: [String]!) {
        removeTestsFromTestSet(issueId: $issueId, testIssueIds: $testIssueIds)
      }
    `;

    const result = await this.graphqlRequest<{ removeTestsFromTestSet: string }>(mutation, {
      issueId: await this.resolveIssueId(testSetRef, 'set'),
      testIssueIds: await this.resolveTestIssueIds(testRefs)
    });
    return result.removeTestsFromTestSet;
  }
}
