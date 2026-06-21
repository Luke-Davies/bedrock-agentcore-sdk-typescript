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
  buildMemoryRecordNumberValue(3),
)
await manager.searchLongTermMemories('open tickets', {
  namespace: 'support/facts/',
  metadataFilters: [priorityFilter], // max 5 expressions
})

// Event metadata filter (used by listEvents).
const eventFilter = buildEventMetadataFilter(
  buildEventLeftExpression('location'),
  OperatorType.EQUALS_TO,
  buildEventRightExpression('NYC'),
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

## Note on `processTurnWithLlm`

A convenience method `processTurnWithLlm(actorId, sessionId, userInput, options)`
— which would retrieve long-term memories, invoke a user-supplied
`llmCallback(userInput, memories) => string`, persist the USER+ASSISTANT turn,
and return `{ memories, response, event }` — is **not present** in this version
of the SDK (`bedrock-agentcore@0.2.4`). No such method exists on
`MemorySessionManager` or `MemorySession` in `src/memory/client.ts`.

To get the equivalent framework-agnostic behavior today, compose the public
primitives directly:

```typescript
async function processTurn(
  manager: MemorySessionManager,
  actorId: string,
  sessionId: string,
  userInput: string,
  llmCallback: (userInput: string, memories: MemoryRecord[]) => Promise<string>,
  namespace: string,
) {
  const memories = await manager.searchLongTermMemories(userInput, { namespace })
  const response = await llmCallback(userInput, memories)
  const event = await manager.addTurns(actorId, sessionId, [
    { type: 'conversational', text: userInput, role: 'USER' },
    { type: 'conversational', text: response, role: 'ASSISTANT' },
  ])
  return { memories, response, event }
}
```

LangGraph users typically orchestrate the LLM in-graph instead and use the
`bedrock-agentcore/memory/langgraph` integration subpath rather than a helper
like this.
