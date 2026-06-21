# Intentional divergences from the Python SDK

This TypeScript SDK aims for behavioural parity with the
[Python Bedrock AgentCore SDK](https://github.com/aws/bedrock-agentcore-sdk-python)
for everything a developer uses to **build and run agents**. Where the two SDKs
differ on purpose — for idiomatic TypeScript/Node reasons, ecosystem
differences, or deliberate scope choices — it is recorded here.

Out of scope by design (not divergences, simply not ported): AWS resource
provisioning / control-plane (create/update/delete of gateways, agent runtimes,
memories, credential providers, policies, payments, evaluation), and
Strands-specific integrations (LangGraph is the preferred framework).

## Conventions & dependencies

- **AWS SDK clients vs framework SDKs.** AWS SDK v3 clients for in-scope features
  are regular `dependencies` (`@aws-sdk/client-bedrock-agentcore`,
  `@aws-sdk/client-sts` for `withIamAccessToken`). Interchangeable third-party
  frameworks are **optional `peerDependencies`** loaded lazily with an actionable
  error (`@langchain/*`, `@ag-ui/*`, `@a2a-js/sdk`, `express`,
  `@opentelemetry/api`). `@modelcontextprotocol/sdk` is a regular dependency — it
  is the gateway MCP transport, not an interchangeable framework. The
  control-plane `@aws-sdk/client-bedrock-agentcore-control` is an
  `optionalDependency` — reachable only via the local-dev identity bootstrap's
  dynamic import.
- **LangGraph integrations** ship as clean stable subpaths (`./<module>/langgraph`),
  not under `./experimental/`.
- **Endpoint override env vars.** Canonical names are
  `BEDROCK_AGENTCORE_{DATA,CONTROL}_PLANE_ENDPOINT`; the Python names
  (`BEDROCK_AGENTCORE_{DP,CP}_ENDPOINT`) are accepted as aliases. An explicit
  override is returned verbatim (so localhost / custom endpoints work), whereas
  the region-derived endpoint is validated against an AWS-domain allowlist.

## Runtime

- **Forwarded `Authorization` header key is lowercase** (`authorization`),
  matching the Node/Fastify/Express convention; Python canonicalizes it to
  `Authorization`. The value is forwarded identically — only the key casing
  differs.
- **`/ping` ping handler is awaited** (TS enhancement); Python's
  `get_current_ping_status` is synchronous.
- **Handler API shape** is a constructor config / explicit `(input, context)`
  signature, not Python's decorators / param-name-based context auto-detection.

## Memory

- **`eventTimestamp`** is passed as a JS `Date`; `@aws-sdk/client-bedrock-agentcore`
  serializes it as float epoch-seconds, preserving milliseconds — so no
  serializer override is needed (Python monkey-patches botocore for this).
- **`deleteAllLongTermMemoriesInNamespace` deletes ALL records** in the
  namespace; the Python SDK silently caps at 10 due to a default. TS is the more
  correct behaviour for a method named "delete all".
- **`AgentCoreMemorySaver` (LangGraph checkpointer) is `@experimental`.** It
  emulates a mutable checkpoint store over AgentCore's immutable append-only
  event log; `put` on the `BaseStore` text-serializes the value. See the
  module TSDoc for caveats.

## Gateway tool-search

- Strands `AgentCoreToolSearchPlugin` / LLM `IntentProvider` are not ported; the
  framework-agnostic `searchTools` + a LangGraph binding + a non-LLM
  `deriveIntentFromMessages` (user-only, PII-safe) are provided instead.

## Header forwarding

- The full Python `is_forwardable_header` / `RESTRICTED_HEADERS` allowlist is
  ported (broadening which app headers reach the handler vs the original TS SDK).
