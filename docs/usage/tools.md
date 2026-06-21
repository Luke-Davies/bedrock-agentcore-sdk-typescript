# Tools: Code Interpreter & Browser

The Bedrock AgentCore SDK ships two managed sandbox tools — a **CodeInterpreter**
(run Python/JS/TS, shell commands, and files in an isolated sandbox) and a
**PlaywrightBrowser** (drive a managed headless Chromium via Playwright). Each
also has a LangGraph wrapper that exposes the operations as `tool()`s for
`createReactAgent`.

## Install

```bash
npm install bedrock-agentcore
# PlaywrightBrowser needs Playwright at runtime:
npm install playwright
# LangGraph wrappers need @langchain/core (optional peer):
npm install @langchain/core @langchain/langgraph
```

`playwright` and `@langchain/core` are declared as **optional peer
dependencies** — install only what your feature uses.

## Import paths (subpath exports)

```typescript
import { CodeInterpreter } from 'bedrock-agentcore/code-interpreter'
import { PlaywrightBrowser } from 'bedrock-agentcore/browser/playwright'
import { Browser, withBrowserSession } from 'bedrock-agentcore/browser'
import { CodeInterpreterTools } from 'bedrock-agentcore/code-interpreter/langgraph'
import { BrowserTools } from 'bedrock-agentcore/browser/langgraph'
```

## CodeInterpreter — end-to-end

```typescript
import { CodeInterpreter } from 'bedrock-agentcore/code-interpreter'

// `await using` auto-stops the session via Symbol.asyncDispose at scope end.
await using interpreter = new CodeInterpreter({ region: 'us-west-2' })

// Sessions auto-start on first use (or call startSession() explicitly).
await interpreter.installPackages(['pandas'])              // pip install
await interpreter.uploadFile('data.csv', 'a,b\n1,2', {
  description: 'two-column sample',
})

const out = await interpreter.executeCode({
  code: "import pandas as pd; print(pd.read_csv('data.csv').sum().to_string())",
  language: 'python',                                       // 'python' | 'javascript' | 'typescript'
})
console.log(out)

await interpreter.executeCommand({ command: 'ls -la' })    // shell command
const csv = await interpreter.downloadFile('data.csv')     // string | Uint8Array
await interpreter.clearContext()                           // reset Python variable state
// session stopped automatically here
```

### Key methods

- `executeCode({ code, language?, clearContext? })` — run code; returns raw output string.
- `executeCommand({ command })` — run a shell command.
- `installPackages(packages, { upgrade? })` — `pip install`; names are validated against an allowlist.
- `uploadFile(path, content, { description? })` / `uploadFiles([{ path, content, description? }])` — write text or `Uint8Array`/`Buffer`; paths must be **relative**.
- `downloadFile(path)` → `string | Uint8Array`; `downloadFiles(paths)` → `Map<path, string | Uint8Array>`. Throws `FileNotFoundError` if nothing read.
- `readFiles` / `writeFiles` / `listFiles` / `removeFiles` — lower-level file ops.
- `startSession({ sessionName?, timeout? })` / `stopSession()` / `getSession()` / `listSessions()`.
- `clearContext()` — clears Python execution state only.
- `[Symbol.asyncDispose]()` — enables `await using`.

## PlaywrightBrowser — end-to-end

```typescript
import { PlaywrightBrowser } from 'bedrock-agentcore/browser/playwright'

const browser = new PlaywrightBrowser({ region: 'us-west-2' })
try {
  await browser.navigate({ url: 'https://example.com' })   // auto-starts session + Playwright
  await browser.click({ selector: 'a' })
  const title = await browser.getText({ selector: 'h1' })
  const png = await browser.screenshot({ encoding: 'base64' })

  // Presigned live-view URL for a human operator (DCV stream). Max/default 300s.
  const liveUrl = await browser.generateLiveViewUrl(300)
  await browser.takeControl()      // disable automation stream → hand to human
  await browser.releaseControl()   // re-enable automation
} finally {
  await browser.stopSession()      // also closes Playwright connections
}
```

### Key methods

- Navigation: `navigate({ url, waitUntil?, timeout? })`, `back()`, `forward()`, `refresh()`.
- Interaction: `click({ selector })`, `type({ selector, text })`, `fill({ selector, value })`, `pressKey(key)`, `waitForSelector({ selector })`, `isVisible({ selector })`.
- Content: `getText({ selector? })`, `getHtml({ selector? })`, `screenshot({ fullPage?, type?, encoding? })`, `evaluate({ script, args? })`, `getCookies()`, `setCookies({ cookies })`.
- Live view & control: `generateLiveViewUrl(expiresIn = 300)` (throws if `expiresIn > 300`), `takeControl()`, `releaseControl()`.
- Session: `startSession({ sessionName?, timeout? })`, `stopSession()`, `attachSession(sessionId)`, `getSession()`, `listSessions()`, `generateWebSocketUrl()`, `[Symbol.asyncDispose]()`.
- `withBrowserSession(config, fn, params?)` (from `bedrock-agentcore/browser`) runs `fn(browser)` and always stops the session.

## LangGraph wrappers

Both wrappers expose a `.tools` array ready for `createReactAgent`. Sessions
auto-start on first tool use; call `stopSession()` when done.

```typescript
import { createReactAgent } from '@langchain/langgraph/prebuilt'
import { CodeInterpreterTools } from 'bedrock-agentcore/code-interpreter/langgraph'
import { BrowserTools } from 'bedrock-agentcore/browser/langgraph'

const code = new CodeInterpreterTools({ region: 'us-west-2' })   // executeCode, fileOperations, executeCommand
const web = new BrowserTools({ region: 'us-west-2' })            // navigate, click, type, getText, getHtml, screenshot, evaluate

const agent = createReactAgent({
  llm,
  tools: [...code.tools, ...web.tools],
})

// getClient() exposes the underlying CodeInterpreter / PlaywrightBrowser.
await code.stopSession()
await web.stopSession()
```

- `CodeInterpreterTools` — 3 tools: `executeCode`, `fileOperations`, `executeCommand`.
- `BrowserTools` — 7 tools: `navigate`, `click`, `type`, `getText`, `getHtml`, `screenshot`, `evaluate`.
- Both: `tools` array, `startSession(sessionName?, timeout?)`, `stopSession()`, `getClient()`.

## Prerequisites & caveats

- Requires AWS credentials (default provider chain or `credentialsProvider` in config) and `bedrock-agentcore` data-plane access in the chosen region.
- Config accepts `{ region?, identifier?, credentialsProvider?, clientConfig?, integrationSource? }`; both default `identifier` to the AWS-provided default sandbox/browser.
- `PlaywrightBrowser` dynamically `import('playwright')` on first use — Playwright must be installed or `navigate`/`click`/etc. throw.
- Session timeout defaults: CodeInterpreter 900s, Browser 3600s (both max 28800s). `generateLiveViewUrl` is capped at 300s.
- `Browser.startSession()` throws if a session is already active (call `stopSession()` first) — an intentional divergence from the Python SDK.
