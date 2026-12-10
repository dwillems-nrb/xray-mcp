#!/usr/bin/env node

import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
  Tool,
} from '@modelcontextprotocol/sdk/types.js';
import { XrayClient, TestCase, TestExecution, TestPlan, TestSet } from './xray-client.js';

// Validate required environment variables
const XRAY_CLIENT_ID = process.env.XRAY_CLIENT_ID;
const XRAY_CLIENT_SECRET = process.env.XRAY_CLIENT_SECRET;

if (!XRAY_CLIENT_ID || !XRAY_CLIENT_SECRET) {
  console.error('Error: XRAY_CLIENT_ID and XRAY_CLIENT_SECRET must be set in environment variables');
  process.exit(1);
}

const isTrue = (v: string | undefined) => /^(1|true|yes)$/i.test(v ?? '');

/** XRAY_READ_ONLY=true exposes only the read tools. */
const READ_ONLY = isTrue(process.env.XRAY_READ_ONLY);
/** delete_test_case is only exposed when XRAY_ENABLE_DELETE=true (and not read-only). */
const ENABLE_DELETE = isTrue(process.env.XRAY_ENABLE_DELETE) && !READ_ONLY;

const WRITE_TOOLS = new Set([
  'create_test_case',
  'delete_test_case',
  'create_test_execution',
  'update_test_run_status',
  'create_test_plan',
  'add_tests_to_test_plan',
  'remove_tests_from_test_plan',
  'create_test_set',
  'add_tests_to_test_set',
  'remove_tests_from_test_set',
]);

// Initialize Xray client
const xrayClient = new XrayClient({
  clientId: XRAY_CLIENT_ID,
  clientSecret: XRAY_CLIENT_SECRET,
  baseUrl: process.env.XRAY_BASE_URL || undefined,
  jiraBaseUrl: process.env.XRAY_JIRA_BASE_URL || undefined,
});

const MAX_RESULTS = {
  type: 'number',
  description: 'Maximum number of results to return (1-100)',
  default: 50,
  minimum: 1,
  maximum: 100,
};

const START = {
  type: 'number',
  description: 'Index of the first result, for pagination (default 0)',
  default: 0,
  minimum: 0,
};

const TEST_REFS = (verb: string) => ({
  type: 'array',
  items: { type: 'string' },
  description: `Tests to ${verb}: Jira keys (e.g. "PROJ-123") or Xray issue ids (e.g. "10001")`,
});

const PROJECT_KEY = {
  type: 'string',
  description: 'The Jira project key (e.g., "PROJ")',
};

const searchTool = (name: string, what: string): Tool => ({
  name,
  description: `Search for ${what} using JQL (Jira Query Language). Results are paginated (max 100 per call).`,
  inputSchema: {
    type: 'object',
    properties: {
      jql: { type: 'string', description: `JQL query to search ${what} (e.g. "project = PROJ AND labels = automation")` },
      maxResults: MAX_RESULTS,
      start: START,
    },
    required: ['jql'],
  },
});

const projectTool = (name: string, what: string): Tool => ({
  name,
  description: `List ${what} of a project. Results are paginated (max 100 per call).`,
  inputSchema: {
    type: 'object',
    properties: { projectKey: PROJECT_KEY, maxResults: MAX_RESULTS, start: START },
    required: ['projectKey'],
  },
});

const createContainerTool = (name: string, what: string): Tool => ({
  name,
  description: `Create a new ${what} in Xray Cloud`,
  inputSchema: {
    type: 'object',
    properties: {
      projectKey: PROJECT_KEY,
      summary: { type: 'string', description: `The ${what} summary/title` },
      description: { type: 'string', description: `The ${what} description` },
      testIssueIds: TEST_REFS(`include in this ${what}`),
      ...(name === 'create_test_execution'
        ? {
            testEnvironments: {
              type: 'array',
              items: { type: 'string' },
              description: 'Test environments (e.g., ["TST", "ACC"])',
            },
          }
        : {}),
    },
    required: ['projectKey', 'summary'],
  },
});

const membershipTool = (name: string, verb: 'add' | 'remove', container: 'plan' | 'set'): Tool => {
  const param = container === 'plan' ? 'testPlanIssueId' : 'testSetIssueId';
  return {
    name,
    description: `${verb === 'add' ? 'Add tests to' : 'Remove tests from'} an existing test ${container}`,
    inputSchema: {
      type: 'object',
      properties: {
        [param]: {
          type: 'string',
          description: `The test ${container}: Jira key (e.g. "PROJ-789") or Xray issue id`,
        },
        testIssueIds: TEST_REFS(verb),
      },
      required: [param, 'testIssueIds'],
    },
  };
};

const getByKeyTool = (name: string, param: string, what: string, example: string): Tool => ({
  name,
  description: `Get details of a specific ${what} by key`,
  inputSchema: {
    type: 'object',
    properties: { [param]: { type: 'string', description: `The ${what} key (e.g., "${example}")` } },
    required: [param],
  },
});

// Define available tools
const allTools: Tool[] = [
  {
    name: 'create_test_case',
    description: 'Create a new test case in Xray Cloud',
    inputSchema: {
      type: 'object',
      properties: {
        projectKey: PROJECT_KEY,
        summary: {
          type: 'string',
          description: 'The test case summary/title',
        },
        description: {
          type: 'string',
          description: 'The test case description (also used as the definition of Generic tests)',
        },
        testType: {
          type: 'string',
          enum: ['Manual', 'Cucumber', 'Generic'],
          description: 'The type of test case (Xray default: Manual)',
        },
        labels: {
          type: 'array',
          items: { type: 'string' },
          description: 'Labels to attach to the test case',
        },
        priority: {
          type: 'string',
          description: 'Priority of the test case (e.g., "High", "Medium", "Low")',
        },
      },
      required: ['projectKey', 'summary'],
    },
  },
  getByKeyTool('get_test_case', 'testKey', 'test case', 'PROJ-123'),
  {
    name: 'delete_test_case',
    description: 'Permanently delete a test case. Irreversible.',
    inputSchema: {
      type: 'object',
      properties: {
        testKey: {
          type: 'string',
          description: 'The test case key to delete (e.g., "PROJ-123")',
        },
      },
      required: ['testKey'],
    },
  },
  searchTool('search_test_cases', 'test cases'),
  projectTool('get_project_test_cases', 'test cases'),

  // Test Execution tools
  createContainerTool('create_test_execution', 'test execution'),
  {
    ...getByKeyTool('get_test_execution', 'testExecutionKey', 'test execution', 'PROJ-456'),
    description: 'Get details of a specific test execution by key, including all its test runs',
  },
  searchTool('search_test_executions', 'test executions'),
  projectTool('get_project_test_executions', 'test executions'),
  {
    name: 'get_test_run_statuses',
    description: 'List the test run statuses configured on this Xray instance (valid values for update_test_run_status)',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'update_test_run_status',
    description:
      'Update the status of a specific test run. The status must be one configured on the instance ' +
      '(see get_test_run_statuses), e.g. PASSED, FAILED, TO DO, EXECUTING, BLOCKED.',
    inputSchema: {
      type: 'object',
      properties: {
        testRunId: {
          type: 'string',
          description: 'The test run ID (obtained from test execution details)',
        },
        status: {
          type: 'string',
          description: 'The new status name, exactly as returned by get_test_run_statuses',
        },
      },
      required: ['testRunId', 'status'],
    },
  },

  // Test Plan tools
  createContainerTool('create_test_plan', 'test plan'),
  {
    ...getByKeyTool('get_test_plan', 'testPlanKey', 'test plan', 'PROJ-789'),
    description: 'Get details of a specific test plan by key, including its first 100 tests and the total',
  },
  searchTool('search_test_plans', 'test plans'),
  projectTool('get_project_test_plans', 'test plans'),
  membershipTool('add_tests_to_test_plan', 'add', 'plan'),
  membershipTool('remove_tests_from_test_plan', 'remove', 'plan'),

  // Test Set tools
  createContainerTool('create_test_set', 'test set'),
  {
    ...getByKeyTool('get_test_set', 'testSetKey', 'test set', 'PROJ-890'),
    description: 'Get details of a specific test set by key, including its first 100 tests and the total',
  },
  searchTool('search_test_sets', 'test sets'),
  projectTool('get_project_test_sets', 'test sets'),
  membershipTool('add_tests_to_test_set', 'add', 'set'),
  membershipTool('remove_tests_from_test_set', 'remove', 'set'),
];

const tools = allTools.filter((tool) => {
  if (READ_ONLY && WRITE_TOOLS.has(tool.name)) return false;
  if (tool.name === 'delete_test_case' && !ENABLE_DELETE) return false;
  return true;
});
const enabledTools = new Set(tools.map((t) => t.name));

// Create server instance
const server = new Server(
  {
    name: 'xray-mcp-server',
    version: '1.1.0',
  },
  {
    capabilities: {
      tools: {},
    },
  }
);

// Handle tool listing
server.setRequestHandler(ListToolsRequestSchema, async () => {
  return { tools };
});

const json = (result: unknown) => ({
  content: [{ type: 'text', text: JSON.stringify(result, null, 2) }],
});
const text = (message: string) => ({ content: [{ type: 'text', text: message }] });

const str = (args: Record<string, unknown>, name: string): string => {
  const v = args[name];
  if (typeof v !== 'string' || v.trim() === '') throw new Error(`Missing or invalid argument: ${name}`);
  return v;
};
const optStr = (args: Record<string, unknown>, name: string): string | undefined => {
  const v = args[name];
  if (v === undefined || v === null) return undefined;
  if (typeof v !== 'string') throw new Error(`Invalid argument: ${name} must be a string`);
  return v;
};
const optStrArray = (args: Record<string, unknown>, name: string): string[] | undefined => {
  const v = args[name];
  if (v === undefined || v === null) return undefined;
  if (!Array.isArray(v) || v.some((x) => typeof x !== 'string')) {
    throw new Error(`Invalid argument: ${name} must be an array of strings`);
  }
  return v as string[];
};
const strArray = (args: Record<string, unknown>, name: string): string[] => {
  const v = optStrArray(args, name);
  if (!v || v.length === 0) throw new Error(`Missing argument: ${name}`);
  return v;
};
const num = (args: Record<string, unknown>, name: string): number | undefined =>
  typeof args[name] === 'number' ? (args[name] as number) : undefined;

// Handle tool execution
server.setRequestHandler(CallToolRequestSchema, async (request) => {
  const { name } = request.params;
  const args = (request.params.arguments ?? {}) as Record<string, unknown>;

  try {
    if (!enabledTools.has(name)) {
      throw new Error(`Unknown or disabled tool: ${name}`);
    }

    switch (name) {
      case 'create_test_case': {
        const testCase: TestCase = {
          projectKey: str(args, 'projectKey'),
          summary: str(args, 'summary'),
          description: optStr(args, 'description'),
          testType: optStr(args, 'testType') as TestCase['testType'],
          labels: optStrArray(args, 'labels'),
          priority: optStr(args, 'priority'),
        };
        return json(await xrayClient.createTestCase(testCase));
      }

      case 'get_test_case':
        return json(await xrayClient.getTestCase(str(args, 'testKey')));

      case 'delete_test_case': {
        const key = str(args, 'testKey');
        await xrayClient.deleteTestCase(key);
        return text(`Test case ${key} deleted successfully`);
      }

      case 'search_test_cases':
        return json(await xrayClient.searchTestCases(str(args, 'jql'), num(args, 'maxResults'), num(args, 'start')));

      case 'get_project_test_cases':
        return json(
          await xrayClient.getTestCasesByProject(str(args, 'projectKey'), num(args, 'maxResults'), num(args, 'start'))
        );

      // Test Execution handlers
      case 'create_test_execution': {
        const testExecution: TestExecution = {
          projectKey: str(args, 'projectKey'),
          summary: str(args, 'summary'),
          description: optStr(args, 'description'),
          testIssueIds: optStrArray(args, 'testIssueIds'),
          testEnvironments: optStrArray(args, 'testEnvironments'),
        };
        return json(await xrayClient.createTestExecution(testExecution));
      }

      case 'get_test_execution':
        return json(await xrayClient.getTestExecution(str(args, 'testExecutionKey')));

      case 'search_test_executions':
        return json(
          await xrayClient.searchTestExecutions(str(args, 'jql'), num(args, 'maxResults'), num(args, 'start'))
        );

      case 'get_project_test_executions':
        return json(
          await xrayClient.getTestExecutionsByProject(str(args, 'projectKey'), num(args, 'maxResults'), num(args, 'start'))
        );

      case 'get_test_run_statuses':
        return json(await xrayClient.getTestRunStatuses());

      case 'update_test_run_status': {
        const runId = str(args, 'testRunId');
        const status = str(args, 'status');
        const result = await xrayClient.updateTestRunStatus(runId, status);
        return text(`Test run ${runId} status updated to ${status}: ${result}`);
      }

      case 'create_test_plan': {
        const testPlan: TestPlan = {
          projectKey: str(args, 'projectKey'),
          summary: str(args, 'summary'),
          description: optStr(args, 'description'),
          testIssueIds: optStrArray(args, 'testIssueIds'),
        };
        return json(await xrayClient.createTestPlan(testPlan));
      }

      case 'get_test_plan':
        return json(await xrayClient.getTestPlan(str(args, 'testPlanKey')));

      case 'search_test_plans':
        return json(await xrayClient.searchTestPlans(str(args, 'jql'), num(args, 'maxResults'), num(args, 'start')));

      case 'get_project_test_plans':
        return json(
          await xrayClient.getTestPlansByProject(str(args, 'projectKey'), num(args, 'maxResults'), num(args, 'start'))
        );

      case 'add_tests_to_test_plan':
        return json(
          await xrayClient.addTestsToTestPlan(str(args, 'testPlanIssueId'), strArray(args, 'testIssueIds'))
        );

      case 'remove_tests_from_test_plan':
        return text(
          await xrayClient.removeTestsFromTestPlan(str(args, 'testPlanIssueId'), strArray(args, 'testIssueIds'))
        );

      case 'create_test_set': {
        const testSet: TestSet = {
          projectKey: str(args, 'projectKey'),
          summary: str(args, 'summary'),
          description: optStr(args, 'description'),
          testIssueIds: optStrArray(args, 'testIssueIds'),
        };
        return json(await xrayClient.createTestSet(testSet));
      }

      case 'get_test_set':
        return json(await xrayClient.getTestSet(str(args, 'testSetKey')));

      case 'search_test_sets':
        return json(await xrayClient.searchTestSets(str(args, 'jql'), num(args, 'maxResults'), num(args, 'start')));

      case 'get_project_test_sets':
        return json(
          await xrayClient.getTestSetsByProject(str(args, 'projectKey'), num(args, 'maxResults'), num(args, 'start'))
        );

      case 'add_tests_to_test_set':
        return json(
          await xrayClient.addTestsToTestSet(str(args, 'testSetIssueId'), strArray(args, 'testIssueIds'))
        );

      case 'remove_tests_from_test_set':
        return text(
          await xrayClient.removeTestsFromTestSet(str(args, 'testSetIssueId'), strArray(args, 'testIssueIds'))
        );

      default:
        throw new Error(`Unknown tool: ${name}`);
    }
  } catch (error) {
    const errorMessage = error instanceof Error ? error.message : String(error);
    return {
      content: [
        {
          type: 'text',
          text: `Error: ${errorMessage}`,
        },
      ],
      isError: true,
    };
  }
});

// Start the server
async function main() {
  const transport = new StdioServerTransport();
  await server.connect(transport);

  // Handle EPIPE errors (broken pipe when client disconnects)
  process.stdout.on('error', (err: NodeJS.ErrnoException) => {
    if (err.code === 'EPIPE') {
      process.exit(0);
    }
  });

  process.stderr.on('error', (err: NodeJS.ErrnoException) => {
    if (err.code === 'EPIPE') {
      process.exit(0);
    }
  });

  // Handle graceful shutdown
  process.on('SIGINT', async () => {
    await server.close();
    process.exit(0);
  });

  process.on('SIGTERM', async () => {
    await server.close();
    process.exit(0);
  });
}

main().catch((error) => {
  console.error('Fatal error in MCP server:', error);
  process.exit(1);
});
