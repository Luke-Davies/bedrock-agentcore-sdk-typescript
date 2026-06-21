# Identity — Outbound Auth

Inject outbound credentials (OAuth2 tokens, API keys, or AWS IAM-signed JWTs) into your agent tools automatically. The SDK provides higher-order function (HOF) wrappers that fetch the credential from AgentCore Identity (or STS) and append it as the **last positional argument** of your wrapped async function.

## Install

```bash
npm install bedrock-agentcore
```

All AWS SDK clients used here (`@aws-sdk/client-bedrock-agentcore`, `@aws-sdk/client-bedrock-agentcore-control`, `@aws-sdk/client-sts`) ship as regular dependencies — no extra peer deps required.

## Import

Everything is exported from the `bedrock-agentcore/identity` subpath:

```typescript
import {
  withAccessToken,   // OAuth2 (M2M / 3LO / token-exchange)
  withApiKey,        // API key from token vault
  withIamAccessToken,// STS GetWebIdentityToken (AWS-signed JWT)
  IdentityClient,    // direct access + 3LO session completion
  DefaultApiTokenPoller,
} from 'bedrock-agentcore/identity'
```

## OAuth2 — `withAccessToken`

```typescript
import { withAccessToken } from 'bedrock-agentcore/identity'

// M2M (client-credentials) — token returned immediately
const listRepos = withAccessToken({
  providerName: 'github',          // a configured credential provider
  scopes: ['repo'],
  authFlow: 'M2M',                 // 'M2M' | 'USER_FEDERATION' | 'ON_BEHALF_OF_TOKEN_EXCHANGE'
})(async (org: string, token: string) => {
  const res = await fetch(`https://api.github.com/orgs/${org}/repos`, {
    headers: { Authorization: `Bearer ${token}` },
  })
  return res.json()
})

await listRepos('my-org') // token injected as the trailing arg
```

For the 3LO **USER_FEDERATION** flow the service returns an authorization URL; surface it to the user via `onAuthUrl`, then the SDK polls until they finish:

```typescript
const readCalendar = withAccessToken({
  providerName: 'google',
  scopes: ['https://www.googleapis.com/auth/calendar.readonly'],
  authFlow: 'USER_FEDERATION',
  onAuthUrl: async (url) => console.log(`Authorize here: ${url}`),
  // optional: customise polling (defaults to 5s interval / 600s timeout)
  // tokenPoller: new DefaultApiTokenPoller(url, pollFn, 3, 300),
})(async (token: string) => {
  /* call Google Calendar with token */
})
```

**Key `OAuth2WrapperConfig` fields**
- `providerName` (required), `scopes` (required), `authFlow` (required).
- `resources?`, `audiences?`, `customState?`, `customParameters?`, `forceAuthentication?`.
- `onAuthUrl?(url)` — callback for the USER_FEDERATION authorization URL.
- `callbackUrl?` — pre-registered OAuth2 return URL (falls back to `context.oauth2CallbackUrl`).
- `tokenPoller?` — custom `TokenPoller` for the polling phase.
- `workloadIdentityToken?` — supply explicitly, else taken from request context, else bootstrapped (see below).
- `region?` — defaults to `AWS_REGION` / `AWS_DEFAULT_REGION` / SDK default.

## API Key — `withApiKey`

```typescript
import { withApiKey } from 'bedrock-agentcore/identity'

const ask = withApiKey({ providerName: 'openai' })(
  async (prompt: string, apiKey: string) => {
    /* call OpenAI with apiKey */
  }
)
await ask('hello')
```

`ApiKeyWrapperConfig`: `providerName` (required), optional `workloadIdentityToken`, optional `region`.

## AWS IAM-signed JWT — `withIamAccessToken`

Mints an AWS-signed JWT via STS `GetWebIdentityToken` for M2M auth with services that validate AWS OIDC tokens. This path is **independent of AgentCore Identity** — no workload token is involved.

```typescript
import { withIamAccessToken } from 'bedrock-agentcore/identity'

const callApi = withIamAccessToken({
  audience: ['https://api.example.com'], // required, populates the `aud` claim
  signingAlgorithm: 'ES384',             // 'ES384' (default) | 'RS256'
  durationSeconds: 300,                  // 60..3600, default 300
  // tags: { team: 'payments' },         // optional custom claims
})(async (query: string, token: string) => {
  const r = await fetch('https://api.example.com/data', {
    headers: { Authorization: `Bearer ${token}` },
  })
  return r.json()
})

await callApi('hello')
```

Throws if `audience` is empty or `durationSeconds` is out of the 60–3600 range.

**Caveat:** requires **AWS IAM Outbound Web Identity Federation** to be enabled for your account, and the execution role must have the `sts:GetWebIdentityToken` permission. If the feature is disabled, the wrapper throws a clear error.

## Workload identity & local development

The OAuth2 / API-key wrappers need a workload access token. Resolution order:

1. `config.workloadIdentityToken` if provided.
2. The request context's `workloadAccessToken` (set by the AgentCore runtime).
3. **Local-dev bootstrap** — only when *not* running inside a container.

When you run a wrapper **outside a container** with no token, the SDK lazily bootstraps a local workload identity: it creates one via the control plane, mints a user-scoped token, and persists `workload_identity_name` / `user_id` to a `.agentcore.json` file in the current working directory so subsequent runs reuse it. This requires valid AWS credentials. (`DOCKER_CONTAINER=1` or a `/.dockerenv` file marks the container case.)

**Inside a container with no token**, bootstrap is skipped and a guidance error is thrown: set the **`X-Amzn-Bedrock-AgentCore-Runtime-User-Id`** header when invoking the runtime via SigV4 inbound auth.

## Completing a 3LO session — `IdentityClient`

```typescript
import { IdentityClient } from 'bedrock-agentcore/identity'

const client = new IdentityClient(/* region? */)
await client.completeResourceTokenAuth(sessionUri, {
  type: 'userId',      // or { type: 'userToken', userToken }
  userId: 'abc123',
})
```

`IdentityClient` also exposes `getOAuth2Token(request)` and `getApiKey(request)` for direct (non-wrapper) access.

## Caveats

- The minted credential is always the **last** positional parameter of your wrapped function — define your `fn` signature accordingly.
- Credential `providerName`s must reference providers already configured in AgentCore Identity.
- Local-dev bootstrap is the only place the control plane is touched; it writes `.agentcore.json` to your CWD (add it to `.gitignore`).
