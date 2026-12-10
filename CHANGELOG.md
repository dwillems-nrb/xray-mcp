# Changelog

## 1.1.0 — 2026-12-10

Hardening fork. Details and rationale: [SECURITY_REVIEW.md](./SECURITY_REVIEW.md).

### Security
- Upgrade vulnerable dependencies (`@modelcontextprotocol/sdk` 1.32.2, `axios` 1.22.0, transitive fixes).
- Validate Jira keys and project keys before building JQL; check that Xray returns the requested key.
- `delete_test_case` hidden unless `XRAY_ENABLE_DELETE=true`; new `XRAY_READ_ONLY=true` mode.
- Configurable https-only `XRAY_BASE_URL`; no redirects with the bearer token; request timeouts.
- Authentication errors no longer echo the response body; tool arguments are type-checked.

### Fixed
- `remove_tests_from_test_plan` / `remove_tests_from_test_set`: invalid GraphQL selection (always failed).
- `update_test_run_status`: statuses validated against the instance instead of a wrong hard-coded enum.
- `get_test_execution`: returns all test runs (was truncated at 100).
- `executedBy` → `executedById` (schema field name).
- `create_test_case`: `unstructured` only for Generic tests; no fake `self` link.
- Re-authenticate once on HTTP 401.

### Added
- `get_test_run_statuses` tool.
- Jira keys accepted wherever issue ids were required.
- `start` pagination parameter; `maxResults` clamped to 1–100.
- Schema-conformance tests against a snapshot of the Xray Cloud GraphQL schema.

### Removed
- `update_test_case` (always failed: Jira fields cannot be updated with Xray credentials).
