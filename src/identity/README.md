# AgentCore Identity SDK

TypeScript SDK for Amazon Bedrock AgentCore Identity - identity and credential management for AI agents.

## Features

- **OAuth2 Authentication**: Automatic token fetching for external services (M2M and USER_FEDERATION flows)
- **API Key Authentication**: Automatic API key retrieval from secure token vault
- **AWS IAM-signed JWTs**: Mint AWS-signed JWTs via STS `GetWebIdentityToken` for M2M auth with OIDC-validating services
- **Custom token polling**: Pluggable `TokenPoller` for the USER_FEDERATION polling phase
- **Local-dev bootstrap**: Automatic workload-identity bootstrap when running outside the AgentCore runtime

## Installation

```bash
npm install bedrock-agentcore
```

## Usage with RuntimeApp

The Identity SDK is designed to work with BedrockAgentCoreApp. The runtime automatically extracts the workload token from request headers and provides it in the context parameter.

### OAuth2 Example

```typescript
import { BedrockAgentCoreApp } from 'bedrock-agentcore/runtime'
import { withAccessToken } from 'bedrock-agentcore/identity'

const app = new BedrockAgentCoreApp({
  invocationHandler: {
    process: async (request, context) => {
      const githubTool = withAccessToken({
        workloadIdentityToken: context.workloadAccessToken!,
        providerName: 'github',
        scopes: ['repo'],
        authFlow: 'M2M',
      })(async (query: string, token: string) => {
        // Token is automatically fetched and injected
        return fetch(`https://api.github.com/search/repositories?q=${query}`, {
          headers: { Authorization: `Bearer ${token}` },
        }).then((r) => r.json())
      })

      return await githubTool(request.query)
    },
  },
})

app.run()
```

### API Key Example

```typescript
import { BedrockAgentCoreApp } from 'bedrock-agentcore/runtime'
import { withApiKey } from 'bedrock-agentcore/identity'

const app = new BedrockAgentCoreApp({
  invocationHandler: {
    process: async (request, context) => {
      const openaiTool = withApiKey({
        workloadIdentityToken: context.workloadAccessToken!,
        providerName: 'openai',
      })(async (prompt: string, apiKey: string) => {
        // API key is automatically fetched and injected
        return fetch('https://api.openai.com/v1/chat/completions', {
          method: 'POST',
          headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
          body: JSON.stringify({ model: 'gpt-4', messages: [{ role: 'user', content: prompt }] }),
        }).then((r) => r.json())
      })

      return await openaiTool(request.prompt)
    },
  },
})

app.run()
```

## Setup

Before using the Identity SDK, you need to create workload identities and credential providers using the AWS SDK:

```bash
npm install @aws-sdk/client-bedrock-agentcore @aws-sdk/client-bedrock-agentcore-control
```

See the [AWS SDK documentation](https://docs.aws.amazon.com/bedrock-agentcore-control/latest/APIReference/Welcome.html) for creating workload identities and credential providers.

## API Reference

### Higher-Order Functions

#### withAccessToken(config)

Wraps a function to automatically fetch and inject OAuth2 token.

**Config:**

- `workloadIdentityToken` - Workload access token (from context; optional, see local-dev bootstrap)
- `providerName` - Name of OAuth2 provider
- `scopes` - OAuth2 scopes to request
- `authFlow` - `'M2M'`, `'USER_FEDERATION'`, or `'ON_BEHALF_OF_TOKEN_EXCHANGE'`
- `onAuthUrl` - Callback for authorization URL (USER_FEDERATION)
- `forceAuthentication` - Force re-authentication
- `callbackUrl` - OAuth2 callback URL
- `customState` - Custom state for validation
- `customParameters` - Custom authorization parameters
- `tokenPoller` - Custom `TokenPoller` for the USER_FEDERATION polling phase (optional)
- `region` - AWS region (optional; defaults to hardened resolution)

The injected credential is always passed as the **trailing positional argument** of
the wrapped function. (This is an idiomatic divergence from the Python SDK, which
injects via a named-kwarg `into` parameter.)

#### withApiKey(config)

Wraps a function to automatically fetch and inject API key.

**Config:**

- `workloadIdentityToken` - Workload access token (from context)
- `providerName` - Name of API key provider
- `region` - AWS region (optional; defaults to hardened resolution)

#### withIamAccessToken(config)

Wraps a function to mint an **AWS-signed JWT** via STS `GetWebIdentityToken` and
inject it as the trailing argument. This is entirely separate from AgentCore Identity
and workload tokens — no `IdentityClient` or workload token is involved. Use it for
M2M authentication with external services that validate AWS-signed OIDC tokens.

```typescript
import { withIamAccessToken } from 'bedrock-agentcore/identity'

const callApi = withIamAccessToken({
  audience: ['https://api.example.com'],
  signingAlgorithm: 'ES384', // or 'RS256'; defaults to 'ES384'
  durationSeconds: 300, // 60..3600; defaults to 300
  tags: { team: 'platform' }, // optional custom JWT claims
})(async (query: string, token: string) => {
  return fetch('https://api.example.com/data', {
    headers: { Authorization: `Bearer ${token}` },
  }).then((r) => r.json())
})

await callApi('hello') // AWS-signed JWT injected automatically
```

**Config:**

- `audience` (required) - Intended recipient(s); populates the JWT `aud` claim
- `signingAlgorithm` - `'ES384'` (default) or `'RS256'`
- `durationSeconds` - Token lifetime, 60..3600 (default 300)
- `tags` - Optional custom claims as a `Record<string, string>`
- `region` - AWS region (optional; defaults to hardened resolution)

**Prerequisites:** Enable AWS IAM Outbound Web Identity Federation for your account,
and grant the execution role `sts:GetWebIdentityToken`. If federation is disabled,
the wrapper throws a clear error explaining that it must be enabled. The external
service must be configured to trust your AWS account's issuer URL.

### Custom Token Poller

USER_FEDERATION flows poll AgentCore Identity for the access token after the user
authorizes. By default a 5-second interval with a 600-second timeout is used
(`DEFAULT_POLLING_INTERVAL_SECONDS` / `DEFAULT_POLLING_TIMEOUT_SECONDS`). Supply a
custom `tokenPoller` via `withAccessToken` config to override the behaviour:

```typescript
import { withAccessToken, DefaultApiTokenPoller, type TokenPoller } from 'bedrock-agentcore/identity'

const myPoller: TokenPoller = {
  async pollForToken() {
    // custom backoff / timeout logic; resolve with the token when ready
    return 'token'
  },
}

const tool = withAccessToken({
  providerName: 'github',
  scopes: ['repo'],
  authFlow: 'USER_FEDERATION',
  tokenPoller: myPoller,
})(async (input: string, token: string) => {
  /* ... */
})
```

### Local-Development Bootstrap

When running **outside** the AgentCore runtime (e.g. on a developer machine) no
workload access token is injected. In that case, if neither `withAccessToken`/`withApiKey`
config nor the request context provides a `workloadIdentityToken`, and the process is
**not** running inside a container, the SDK automatically bootstraps a local-development
workload identity:

1. Reads/writes `.agentcore.json` in the current working directory.
2. Creates a workload identity via the control plane (only if not already persisted).
3. Mints a random user id.
4. Obtains a workload access token via the data plane.

This is the only place the Identity SDK touches the control plane, and the
control-plane client is imported lazily — normal in-runtime usage never loads it.

When running **inside a container** (detected via `DOCKER_CONTAINER=1` or the presence
of `/.dockerenv`) with no workload token, the bootstrap is skipped and a guidance error
is thrown instead, directing you to set the `X-Amzn-Bedrock-AgentCore-Runtime-User-Id`
header on SIGV4 inbound requests (see the
[AgentCore runtime OAuth docs](https://docs.aws.amazon.com/bedrock-agentcore/latest/devguide/runtime-oauth.html)).

## How It Works

### Request Flow

1. **AgentCore Runtime** invokes your agent with WorkloadAccessToken header
2. **BedrockAgentCoreApp** extracts token and adds to context
3. **Your handler** receives context with workloadAccessToken
4. **Identity SDK** uses token to fetch OAuth2 tokens or API keys
5. **Your code** uses credentials to call external services

### Authentication Flows

**Inbound (Agent Receives Request):**

- SigV4: IAM signature → Runtime validates → Provides workload token
- JWT: Bearer token → Runtime validates → Provides workload token

**Outbound (Agent Calls External Service):**

- OAuth2 M2M: Workload token → Client credentials → Access token
- OAuth2 USER_FEDERATION: Workload token → Auth URL → User consent → Access token
- API Key: Workload token → API key retrieval

## Related Documentation

- [AWS AgentCore Identity Documentation](https://docs.aws.amazon.com/bedrock-agentcore/latest/devguide/identity.html)
- [Control Plane API Reference](https://docs.aws.amazon.com/bedrock-agentcore-control/latest/APIReference/API_Operations.html)
- [Data Plane API Reference](https://docs.aws.amazon.com/bedrock-agentcore/latest/APIReference/API_Operations.html)
