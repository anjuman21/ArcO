# ArcO

One room, several AI models. You send one message, and every enabled participant (Claude, Perplexity, Gemini, ChatGPT and Muse by default) answers once in the same shared conversation. Claude is the Headmaster by default. It can write a synthesis of the round when you ask for one.

ArcO calls each provider only through its **official API**. It never scrapes chat sites, reuses cookies or asks for consumer-account passwords. A participant with no connected provider runs in **demo mode**: its replies are clearly labelled *Simulated* and no provider is called.

## Run it locally

Requirements: Node 20+, pnpm, PostgreSQL 16 (or Docker).

```bash
docker compose up -d
```

```bash
cp .env.example .env.local
```

Fill in two secrets in `.env.local`. Run this twice and paste one value into `AUTH_SECRET` and the other into `CREDENTIAL_ENCRYPTION_KEY`:

```bash
node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"
```

```bash
pnpm install
```

```bash
pnpm db:migrate
```

```bash
pnpm dev
```

Open http://localhost:3000. With `ARCO_OWNER_PASSWORD` empty, development signs you in automatically as the host. Set a password before exposing the app on a network. In production, sign-in is always required, so nobody can sign in until a password is set.

**Without Docker:** create a `arco` role and two databases, `arco` and `arco_test`, owned by it, then point `DATABASE_URL` at `arco`.

### Connect real providers

Go to **Participants → Providers → Connect**, paste an API key (or choose a key from the server environment), then **Test connection**. A successful test fetches the provider's real model list. Participants on that provider switch from demo to live.

| Participant (role) | Provider | Key from | Notes |
|---|---|---|---|
| Claude (Headmaster) | Anthropic Messages API | platform.claude.com | Needs a funded API account. A Claude Pro/Max plan is not an API key. |
| Perplexity (Research & Fact Checker) | Perplexity Sonar API | perplexity.ai/account/api | Pay-as-you-go. Testing the connection sends one billed request, so you must confirm it first. |
| Gemini (Google Data Intelligence) | Gemini Developer API | aistudio.google.com/apikey | Has a free tier for some models. Private Google data needs a Google MCP server. |
| ChatGPT (Image Generation Specialist) | OpenAI Responses + Images API | platform.openai.com/api-keys | Images only when you turn on “Generate image” for a message. |
| Muse (Social Media Specialist) | **Not chosen** | – | The provider behind “Muse” is not identified, so no endpoint is invented. Assign it to a connected provider in its settings. |

### Spending controls

Paid requests are **off by default**. The server enforces these in **Settings** (the page only displays them):

- A kill switch that blocks every paid request.
- A global monthly budget, plus a budget per connection.
- A per-connection opt-in to paid requests.
- A limit on paid requests per message.
- Confirmation before a paid round, showing an estimate.

Costs come from the provider when it reports them, or from prices you enter. ArcO never invents a price. When a cost is unknown, a conservative reservation is held against the budget instead.

### MCP tools

In **Integrations**, add a remote MCP server (Streamable HTTP or SSE, with an optional bearer token). Then discover its tools and enable the ones you want.

- Tools that look like write actions, and tools whose type is unknown, always need your approval in the room before they run.
- Tool output is treated as untrusted data.
- Private and localhost addresses are blocked unless you set `ARCO_ALLOW_PRIVATE_MCP=true`.

## Tests

```bash
pnpm typecheck
```

```bash
pnpm lint
```

```bash
pnpm test
```

```bash
pnpm build
```

`pnpm test` runs the unit and integration tests (Vitest) against the `arco_test` database. It drops and re-creates the schema on every run. Set `TEST_DATABASE_URL` to use a different database. The integration tests use a mocked model adapter and a **real** local MCP server built with the official SDK.

```bash
pnpm test:e2e
```

The e2e smoke test (Playwright) starts or reuses `pnpm dev` and checks two things: one message gets one reply from every enabled participant, and each reply is labelled Simulated when no provider is connected. Run `npx playwright install chromium` once first. Alternatively, set `PW_CHROMIUM_PATH` to an existing Chromium binary.

## Architecture

- **Next.js App Router.** API routes live in `src/app/api`. Server-only code lives in `src/lib/server`.
- **Database.** PostgreSQL with Drizzle. The schema is `src/lib/db/schema.ts`; migrations are in `drizzle/`.
- **Provider adapters.** `src/lib/providers` holds one adapter per documented API, plus the capability registry and the demo adapter.
- **Orchestrator.** `src/lib/orchestrator` runs a round. It builds each participant's context from the shared thread and runs participants in parallel with limits. Each participant gets its own timeout, cancellation, retry and budget reservation. The orchestrator also runs the MCP tool loop with approvals and the Headmaster synthesis. Live updates stream to the room over Server-Sent Events.
- **Security.**
  - Keys are encrypted with AES-256-GCM and are never returned to the browser or written to logs.
  - Sessions use an HMAC-signed cookie.
  - API calls are origin-checked and rate-limited.
  - Outbound MCP requests are SSRF-guarded: every redirect hop is re-checked, and credentials are stripped when a redirect leaves the original host.

## Status and limitations

- **No provider has been tested with a real key yet.**
  - All four adapters are unit-tested against mocked streams written from each provider's published API docs.
  - Test each connection in the app once you add keys.
- **Muse has no provider** until you decide which service it is.
- **OAuth sign-in for model inference is not implemented.** None of these providers documents it for third-party apps. MCP server OAuth is not implemented either; use a bearer token.
- **Single process.** Running rounds, tool approvals and rate limits live in memory, so run one app instance. After a restart, rounds that were interrupted are marked as failed and can be retried.
- **SSRF protection checks each resolved address**, but a DNS-rebinding window remains between the check and the connection.
