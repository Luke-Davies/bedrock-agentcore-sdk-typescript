# Memory Data-Plane (`bedrock-agentcore/memory`)

The data-plane surface a running agent uses to store and retrieve conversational
events (short-term memory) and semantic memory records (long-term memory) in AWS
Bedrock AgentCore Memory. The primary entry point is `MemorySessionManager`,
which produces per-(actor, session) `MemorySession` and per-actor `Actor` handles.

> Prerequisite: a Memory resource (and any long-term-memory **strategies** you
> want to query) must be **provisioned out-of-band** via the control plane.
> `memoryId` refers to that already-existing resource. This module is data-plane
> only — it does not create, list, or delete memory resources or strategies.

## Install

```bash
npm install bedrock-agentcore @aws-sdk/client-bedrock-agentcore
```

`@aws-sdk/client-bedrock-agentcore` and `@aws-sdk/types` are peer dependencies
(the SDK types — `Event`, `MemoryRecord`, filter expressions — are re-exported
from it). `zod` backs the exported validation schemas.

## Imports

```typescript
import {
  MemorySessionManager,
  MemorySession,
  Actor,
  // metadata filter builders
  buildMemoryRecordLeftExpression,
  buildMemoryRecordNumberValue,
  buildMemoryMetadataFilter,
  MemoryRecordOperatorType,
  buildEventLeftExpression,
  buildEventRightExpression,
  buildEventMetadataFilter,
  OperatorType,
  // types
  type InputMessage,
  type EventMessage,
  type MemoryRecord,
} from 'bedrock-agentcore/memory'
```

## Minimal end-to-end example

```typescript
import { MemorySessionManager } from 'bedrock-agentcore/memory'

const manager = new MemorySessionManager({
  memoryId: 'mem-123', // an already-provisioned Memory resource
  region: 'us-west-2',
})

const actorId = 'user-1'
const sessionId = 'session-1'

// 1. Persist a USER + ASSISTANT turn into short-term memory (CreateEvent).
await manager.addTurns(actorId, sessionId, [
  { type: 'conversational', text: 'What time zone is Tokyo?', role: 'USER' },
  { type: 'conversational', text: 'Tokyo is UTC+9 (JST).', role: 'ASSISTANT' },
])

// 2. Read recent conversational context back (grouped into turns).
const turns = await manager.getLastKTurns(actorId, sessionId, { k: 5 })
for (const turn of turns) {
  for (const msg of turn) {
    console.log(msg.role, msg.content?.text)
  }
}

// 3. Semantic search over long-term memory (requires an LTM strategy + namespace).
const memories = await manager.searchLongTermMemories('Tokyo time zone', {
  namespace: 'support/facts/session-1/',
  topK: 3,
})
console.log(memories.map((m) => m.content))
```

### Session / Actor handles

```typescript
const session = manager.createMemorySession('user-1') // session id auto-generated if omitted
await session.addTurns([{ type: 'conversational', text: 'Hi', role: 'USER' }])
const recent = await session.getLastKTurns({ k: 3 })

const actor = session.getActor()
const sessions = await actor.listSessions()
```

### Metadata filters

```typescript
// LTM record filter (used by searchLongTermMemories / listLongTermMemoryRecords).
const priorityFilter = buildMemoryMetadataFilter(
  buildMemoryRecordLeftExpression('priority'),
  MemoryRecordOperatorType.GREATER_THAN,
  buildMemoryRecordNumberValue(3)
)
await manager.searchLongTermMemories('open tickets', {
  namespace: 'support/facts/',
  metadataFilters: [priorityFilter], // max 5 expressions
})

// Event metadata filter (used by listEvents).
const eventFilter = buildEventMetadataFilter(
  buildEventLeftExpression('location'),
  OperatorType.EQUALS_TO,
  buildEventRightExpression('NYC')
)
await manager.listEvents('user-1', 'session-1', { eventMetadata: [eventFilter] })
```

## Key methods (`MemorySessionManager`)

Short-term (events):

- `addTurns(actorId, sessionId, messages, options?)` — store conversational
  and/or blob turns (`CreateEvent`). `InputMessage` is either
  `{ type: 'conversational', text, role }` (role: `USER` | `ASSISTANT` | `TOOL` |
  `OTHER`) or `{ type: 'blob', data }`. Throws if `messages` is empty.
- `getLastKTurns(actorId, sessionId, { k?, branchName?, maxResults? })` — returns
  `EventMessage[][]`; a new turn starts at each `USER` message.
- `listEvents(actorId, sessionId, options?)` — auto-paginated; supports
  `branchName`, `includeParentBranches`, `eventMetadata`, `includePayload`.
- `getEvent` / `deleteEvent`, `listBranches`, `forkConversation`.

Long-term (records):

- `searchLongTermMemories(query, options?)` — semantic search
  (`RetrieveMemoryRecords`). Provide exactly one of `namespace`, `namespacePath`,
  or the deprecated `namespacePrefix`. Options: `topK`, `strategyId`, `maxResults`,
  `metadataFilters` (max 5).
- `listLongTermMemoryRecords(options?)` — list a namespace without a query
  (auto-paginated).
- `createMemoryRecords(records, options?)` — direct write path
  (`BatchCreateMemoryRecords`); content is **text-only** (serialize structured
  data yourself).
- `getMemoryRecord`, `deleteMemoryRecord`, `deleteAllLongTermMemoriesInNamespace`.

Turn orchestration:

- `processTurnWithLlm(actorId, sessionId, userInput, options)` — retrieve LTM,
  invoke an `llmCallback`, persist the USER+ASSISTANT turn, and return
  `{ memories, response, event }`. See [`processTurnWithLlm`](#processturnwithllm).

Actors & sessions:

- `listActors()`, `listActorSessions(actorId)`.
- `createMemorySession(actorId, sessionId?)` — local handle, no network call.

`MemorySession` mirrors these methods with the actor/session arguments bound;
`Actor.listSessions()` is the actor-scoped variant.

## Caveats

- **Namespaces:** exactly one of `namespace` (exact match) or `namespacePath`
  (path prefix) per call; the two are mutually exclusive and wildcards (`*`) are
  rejected. `namespacePrefix` is a **deprecated** alias for `namespace`.
- **Filter operator pairing:** `EXISTS` / `NOT_EXISTS` must omit a right operand;
  all other operators require one (`buildMemoryMetadataFilter` enforces this).
- **Text-only LTM content:** memory records store `content.text` only.

## `processTurnWithLlm`

`processTurnWithLlm` is a framework-agnostic convenience that drives a single
conversational turn end-to-end: it retrieves relevant long-term memories,
invokes a user-supplied LLM callback to produce the assistant response, then
persists the USER + ASSISTANT turn to short-term memory. It composes the public
`searchLongTermMemories` + `addTurns` primitives and issues no new SDK calls.

```typescript
manager.processTurnWithLlm(actorId, sessionId, userInput, options)
// or, on a bound session handle:
session.processTurnWithLlm(userInput, options)
```

`options`:

- `retrievalConfig?: Record<namespaceTemplate, RetrievalConfig>` — namespace-keyed
  retrieval. Each key is a namespace **template** supporting the `{actorId}`,
  `{sessionId}`, `{strategyId}`, and `{memoryStrategyId}` placeholders (the last
  two resolve from the config's `strategyId`, or the empty string). Each
  `RetrievalConfig` value is `{ topK?, relevanceScore?, strategyId?, retrievalQuery? }`.
  Omit it (or pass `{}`) to skip retrieval entirely.
- `llmCallback: (userInput, memories) => string | Promise<string>` — produces the
  assistant response from the user input and the retrieved
  `MemoryRecordSummary[]`. May be synchronous or asynchronous. Throws if it
  returns a non-string value.
- `eventTimestamp?: Date` — timestamp for the stored turn (defaults to now).
- `metadata?: Record<string, EventMetadataValue>` — custom metadata for the
  stored event.

Behavior, for each entry in `retrievalConfig`:

1. The namespace template is resolved by substituting the placeholders.
2. A semantic search runs. When the config sets `retrievalQuery`, it is
   **prepended** to the user input to form the query (`"${retrievalQuery} ${userInput}"`);
   otherwise the bare `userInput` is used. `topK` defaults to `10`.
3. Results are filtered by `relevanceScore`. The default is `0.0`, which disables
   filtering (every record is kept); a positive value keeps records whose score
   is `>= relevanceScore`. A record whose score is **missing** is treated as
   meeting the threshold and is retained.

The collected records are passed to `llmCallback`, the USER + ASSISTANT turn is
stored, and the method returns `{ memories, response, event }`.

```typescript
import { MemorySessionManager } from 'bedrock-agentcore/memory'

const manager = new MemorySessionManager({ memoryId: 'mem-123', region: 'us-west-2' })

const { memories, response, event } = await manager.processTurnWithLlm(
  'user-1',
  'session-1',
  'What time zone is Tokyo in?',
  {
    retrievalConfig: {
      // Resolves to e.g. `support/facts/user-1/session-1/`.
      'support/facts/{actorId}/{sessionId}/': { topK: 5, relevanceScore: 0.3 },
    },
    llmCallback: async (userInput, retrieved) => {
      const context = retrieved.map((m) => m.content?.text).join('\n')
      // Call your model of choice here; return the assistant's reply as a string.
      return `Based on ${retrieved.length} memories: Tokyo is UTC+9 (JST).`
    },
  }
)

console.log(response) // the assistant reply that was stored
console.log(event.eventId) // the CreateEvent id for the persisted turn
console.log(memories.length) // long-term records that informed the reply
```

LangGraph users typically orchestrate the LLM in-graph instead and use the
`bedrock-agentcore/memory/langgraph` integration subpath rather than this helper.
