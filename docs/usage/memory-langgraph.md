# Memory: LangGraph Integration

Adapt AWS Bedrock AgentCore Memory to LangGraph's persistence contracts. The integration ships two adapters: **`AgentCoreMemoryStore`** (a `BaseStore` over AgentCore long-term-memory records for cross-thread/agent memory) and the **`AgentCoreMemorySaver`** (an `@experimental` `BaseCheckpointSaver` over AgentCore short-term events for graph checkpointing).

## Install

```bash
npm install bedrock-agentcore @langchain/langgraph-checkpoint
# typically also installed for a real graph:
npm install @langchain/langgraph @langchain/core
```

`@langchain/langgraph-checkpoint` is an **optional peer dependency** (`^1.1.1`). Importing this subpath requires it to be installed.

## Imports

```typescript
import { MemorySessionManager } from 'bedrock-agentcore/memory'
import {
  AgentCoreMemoryStore,
  AgentCoreMemorySaver,
  LG_KEY_METADATA_KEY, // = 'lgKey'
} from 'bedrock-agentcore/memory/langgraph'
import type {
  AgentCoreMemoryStoreConfig,
  AgentCoreMemorySaverConfig,
} from 'bedrock-agentcore/memory/langgraph'
```

## End-to-end example: wiring a graph

Both adapters are constructed from a shared `MemorySessionManager` (the AgentCore data-plane) and passed to `compile()` as `store` and `checkpointer`.

```typescript
import { StateGraph, MessagesAnnotation } from '@langchain/langgraph'
import { MemorySessionManager } from 'bedrock-agentcore/memory'
import { AgentCoreMemoryStore, AgentCoreMemorySaver } from 'bedrock-agentcore/memory/langgraph'

const manager = new MemorySessionManager({ memoryId: 'mem-123', region: 'us-east-1' })

// Long-term memory (cross-thread): BaseStore
const store = new AgentCoreMemoryStore({ manager, actorId: 'agent-1' })

// Checkpointing (per-thread short-term state): BaseCheckpointSaver (experimental)
const checkpointer = new AgentCoreMemorySaver({ manager, actorId: 'agent-1' })

const graph = new StateGraph(MessagesAnnotation)
  .addNode('respond', async (state, config) => {
    // The store is injected via config.store inside nodes
    const hits = await config.store?.search(['users', 'u1'], { query: 'preferences?' })
    return { messages: [/* ...model output... */] }
  })
  .addEdge('__start__', 'respond')
  .compile({ store, checkpointer })

// thread_id maps to the AgentCore sessionId; checkpoints are scoped to it.
await graph.invoke(
  { messages: [{ role: 'user', content: 'hi' }] },
  { configurable: { thread_id: 'session-1' } }
)
```

## `AgentCoreMemoryStore` (long-term memory)

Persists LangGraph items as AgentCore memory records and implements the full `BaseStore` surface: `get`, `put`, `search`, `delete`, `listNamespaces`, `batch`.

`AgentCoreMemoryStoreConfig`:
- `manager` (required) — the `MemorySessionManager`.
- `actorId?` — recorded in record metadata for traceability (does **not** scope reads/writes; namespaces fully determine scope).
- `strategyId?` — memory-strategy id applied to record creation and retrieval.
- `retrieval?` — `CoreRetrievalConfig` defaults for `search` (e.g. `topK`, `relevanceScore`, `strategyId`). The `relevanceScore` threshold is applied **client-side** after retrieval.

Method notes:
- `put(namespace, key, value)` — serializes `value` with `JSON.stringify` into record text; the LangGraph `key` is stored in metadata under `LG_KEY_METADATA_KEY` (`'lgKey'`).
- `search(prefix, { query, limit, filter, offset })` — with a non-empty `query` runs semantic search (highest-score first); otherwise lists records. `filter` supports **string-equality only** (non-string filter values are ignored).
- `get(namespace, key)` / `delete(namespace, key)` — `key` is the AgentCore `memoryRecordId` (see caveat). `get` returns `null` when not found.

### `put()` text-serialization caveat (important)

AgentCore records hold **text-only** content with a **service-assigned `memoryRecordId`**, so the mapping is lossy versus LangGraph's key-addressable JSON store:
- `value` is `JSON.stringify`'d into record text; on read it is `JSON.parse`'d back. If parsing fails, the raw text is surfaced under a `text` field.
- The caller's `key` is preserved only in metadata (`lgKey`) — it is **not** used to address the record. Consequently **`put` appends a new record rather than overwriting** a prior value for the same logical key.
- On returned items, `key` is the canonical AgentCore `memoryRecordId` — use that value for subsequent `get`/`delete`.
- `listNamespaces` is best-effort and bounded by the number of records listed (AgentCore has no namespace-listing API); not exhaustive for very large namespaces.

## `AgentCoreMemorySaver` (checkpointer, @experimental)

A `BaseCheckpointSaver` storing each checkpoint and pending write as its own immutable **blob event** in an AgentCore session. Implements `put`, `putWrites`, `getTuple`, `list`, `deleteThread`.

`AgentCoreMemorySaverConfig`:
- `manager` (required) — the `MemorySessionManager`.
- `actorId` (**required**) — the actor under which checkpoint events are stored; all thread checkpoints are scoped to this actor + session.
- `serde?` — a `SerializerProtocol` to round-trip checkpoints/writes; defaults to LangGraph's `JsonPlusSerializer`.

Behavior:
- LangGraph `thread_id` → AgentCore `sessionId`; `config.configurable.thread_id` is **required** on writes.
- Reproduces the reference `MemorySaver` read semantics (pending-write de-duplication, parent-chain reconstruction) over the append-only log.
- `deleteThread(threadId)` removes all checkpoint/write events it owns in that session.

### Caveats

- `@experimental` — built on AgentCore's append-only, immutable event model, which differs structurally from LangGraph's mutable checkpoint store. Validate against your workload before production use.
- **Append-only, never compacted.** Updating a checkpoint or re-running a task appends events; superseded events remain until `deleteThread` is called, so storage grows over time.
- **No extraction strategy.** Checkpoint sessions hold opaque serialized blobs, not real conversation turns. Do **not** attach a long-term-memory extraction strategy to a memory resource used for checkpointing.

## Prerequisites

- A provisioned AgentCore **Memory resource** (`memoryId`) and AWS credentials (default Node credential chain, or `credentialsProvider`/`region` on `MemorySessionManagerConfig`).
- For the store's semantic `search` and any `strategyId`-scoped retrieval, the memory resource must have the relevant long-term-memory strategy configured.
