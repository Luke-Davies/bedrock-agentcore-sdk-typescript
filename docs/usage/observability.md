# Observability (OpenTelemetry tracing)

The Bedrock AgentCore runtime integrates with OpenTelemetry **without owning the tracing pipeline**. `BedrockAgentCoreApp` auto-registers a `BaggageSpanProcessor` on the *ambient* OTEL `TracerProvider` (it never creates a provider or exporter). The processor stamps spans with routing-experiment attributes parsed from the request's W3C `baggage` header.

> **Preview:** The routing-experiment attributes are in preview and may change in future releases.

## Install

The SDK ships the processor; `@opentelemetry/api` is an **optional peer dependency** you only need when you want traces. To actually export spans, run under the AWS Distro for OpenTelemetry (ADOT) Node auto-instrumentation.

```bash
npm install bedrock-agentcore
# optional peer — required for any tracing to happen:
npm install @opentelemetry/api
# the ADOT runtime that creates the TracerProvider + OTLP exporter:
npm install @aws/aws-distro-opentelemetry-node-autoinstrumentation
```

When `@opentelemetry/api` is **not** installed, registration silently no-ops and the rest of the SDK behaves normally.

## Import

Subpath: `bedrock-agentcore/runtime`.

```typescript
import {
  BaggageSpanProcessor,
  ensureBaggageProcessorRegistered,
  BAGGAGE_KEY_EXPERIMENT_ARN,
  BAGGAGE_KEY_EXPERIMENT_VARIANT,
} from 'bedrock-agentcore/runtime'
```

## How it works

- On construction (and on each request, to catch a provider swap), `BedrockAgentCoreApp` calls `ensureBaggageProcessorRegistered()` for you. You usually do **not** call it directly.
- The SDK never creates a `TracerProvider` or exporter. It only registers a `SpanProcessor` on whatever provider ADOT auto-instrumentation already set up.
- The processor reads only these two routing-experiment string attributes from request `baggage` (never request/response payload), and sets them on each span when present:
  - `aws.agentcore.gateway.routing_experiment_arn` (`BAGGAGE_KEY_EXPERIMENT_ARN`)
  - `aws.agentcore.gateway.routing_experiment_variant_name` (`BAGGAGE_KEY_EXPERIMENT_VARIANT`)

## Minimal end-to-end example

The integration is automatic — just build the app as usual. Tracing flows once Node is started under the ADOT register hook.

```typescript
// app.ts
import { BedrockAgentCoreApp } from 'bedrock-agentcore/runtime'

const app = new BedrockAgentCoreApp({
  invocationHandler: {
    process: async (request, context) => {
      // Any span created during this handler (and the root POST /invocations
      // server span) is automatically stamped with the routing-experiment
      // attributes when the request carries them in its W3C baggage header.
      return { echo: request, sessionId: context.sessionId }
    },
  },
})

app.run()
```

Start the process with the ADOT auto-instrumentation register hook so a `TracerProvider`, the OTLP exporter, and framework auto-instrumentation are set up:

```bash
node --require @aws/aws-distro-opentelemetry-node-autoinstrumentation/register app.js
```

That `--require` flag is the load-bearing part: without it (or some other ambient provider), there is no provider to register on, so no spans are exported.

### Manual / advanced registration

If you manage your own provider lifecycle, you can register the processor explicitly. It is idempotent (once per provider instance) and re-registers when the global provider is replaced:

```typescript
import { ensureBaggageProcessorRegistered } from 'bedrock-agentcore/runtime'

// Call after your TracerProvider is set as the global provider.
ensureBaggageProcessorRegistered()
```

You can also add the processor directly to a provider you own:

```typescript
import { BaggageSpanProcessor } from 'bedrock-agentcore/runtime'
import { NodeTracerProvider } from '@opentelemetry/sdk-trace-node'

const provider = new NodeTracerProvider()
provider.addSpanProcessor(new BaggageSpanProcessor())
```

## Key exports

- **`BaggageSpanProcessor`** — `SpanProcessor` whose `onStart` stamps the two routing-experiment attributes from the active `RequestContext` (falling back to OTEL baggage on the span's parent context). `onEnd`, `shutdown`, and `forceFlush` are no-ops.
- **`ensureBaggageProcessorRegistered()`** — registers `BaggageSpanProcessor` on the ambient `TracerProvider`; no-ops when `@opentelemetry/api` is absent, when the provider is a Noop/Proxy without a delegate, or when the provider lacks `addSpanProcessor` (e.g. SDK 2.x). Idempotent per provider; re-registers on a provider swap.
- **`BAGGAGE_KEY_EXPERIMENT_ARN`** — the baggage/attribute key `'aws.agentcore.gateway.routing_experiment_arn'`.
- **`BAGGAGE_KEY_EXPERIMENT_VARIANT`** — the baggage/attribute key `'aws.agentcore.gateway.routing_experiment_variant_name'`.

## Caveats

- **No exporter is created by the SDK.** You must supply an ambient provider/exporter (ADOT register hook is the supported path) or no traces are emitted.
- **No-op without `@opentelemetry/api`.** The module uses type-only OTEL imports and lazily `require`s `@opentelemetry/api`; if it is missing, registration silently no-ops.
- **Preview attributes.** The two routing-experiment attributes are gateway-specific and in preview; they may change in future releases.
- **No user content in spans.** Only the two routing-experiment string values are ever read or written — nothing derived from request or response payloads.
