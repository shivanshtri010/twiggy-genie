# Twiggy Genie — MCP-Native Food Ordering System

An MCP-native food ordering system: a commerce backend, a remote MCP server, and Genie — a web agent that uses the same tools as external assistants.

> **The LLM interprets the request. The backend decides what is allowed. The customer approves what gets ordered.**

---

## 🎯 Scope

| Item | Decision |
|------|----------|
| M1–M6 | ✅ Built |
| G1 streaming and tool trace | ✅ Built |
| G3 live tracking (SSE) | ✅ Built |
| Hinglish | ✅ First bonus |
| G2 preference memory | Deferred |
| Party Rooms, voice, weather suggestions | Deferred |

---

## 🏗️ Architecture

```
┌─────────────┐      ┌──────────────────┐      ┌─────────┐
│ Genie Web   │─────▶│ Genie Agent      │─────▶│ MCP     │
│ (Next.js)   │      │ (streaming chat) │      │ Server  │
└─────────────┘      └──────────────────┘      └────┬────┘
                                                      │
┌─────────────┐      ┌──────────────────┐            │
│ External    │─────▶│ MCP Clients      │────────────┘
│ (Claude,    │      │ (Cursor, etc.)   │
│  Cursor)    │      └──────────────────┘
└─────────────┘                                              │
                                                      ┌──────▼──────┐
                                                      │ Commerce  │
                                                      │ Services  │
                                                      │ + Safety  │
                                                      │ Policy    │
                                                      │ Engine    │
                                                      └──────┬──────┘
                                                             │
                                                      ┌──────▼──────┐
                                                      │ PostgreSQL│
                                                      └─────────────┘
```

Genie has **no private ordering path**. All cart and order actions go through MCP.

---

## 📚 Stack

| Layer | Choice |
|-------|--------|
| Web | Next.js 14, React, TypeScript, Tailwind CSS |
| Backend | Node.js, Fastify (modular monolith) |
| Data | PostgreSQL, Prisma ORM |
| Contracts | Zod (shared package `@twiggy/shared`) |
| MCP | `@modelcontextprotocol/sdk` v1, Streamable HTTP at `/mcp` |
| Agent | Rule-based constraint parser + streaming SSE |
| Order Simulator | Database-backed, SSE streaming |
| Tests | Vitest, MCP Inspector |

---

## 📁 Project Structure

```
twiggy/
├── prisma/
│   └── schema.prisma          # Data model (PostgreSQL)
├── packages/
│   └── shared/
│       └── src/index.ts       # Zod schemas + types (shared)
├── apps/
│   ├── api/
│   │   ├── src/
│   │   │   ├── index.ts       # Fastify entry point + SSE tracking
│   │   │   ├── lib/           # Prisma client, auth (token hash/verify)
│   │   │   ├── routes/        # auth (/api/eval/token), mcp-rest wrappers
│   │   │   ├── mcp/           # MCP server (Streamable HTTP) + all 12 tools
│   │   │   ├── services/      # SafetyPolicyEngine, order-simulator
│   │   │   └── plugins/       # CORS
│   │   └── package.json
│   └── web/
│       ├── src/
│       │   ├── app/
│       │   │   ├── page.tsx   # Genie chat UI (streaming, cart, tracking)
│       │   │   ├── api/chat/route.ts   # Streaming SSE chat endpoint
│       │   │   └── globals.css
│       │   └── components/
│       └── package.json
├── scripts/
│   ├── seed-dataset.ts        # 120 restaurants, ~2800 dishes (6 cities)
│   └── eval-run.ts            # Eval script (18 intents)
├── datasets/                  # Place for external dataset files
├── .env.example
├── docker-compose.yml         # PostgreSQL service
├── README.md
├── ARCHITECTURE.md
└── package.json
```

---

## 🚀 Quick Start

### Prerequisites

- Node.js >= 20
- PostgreSQL database

### 1. Install dependencies

```bash
cd /path/to/twiggy
npm install
```

### 2. Database Setup

```bash
cp .env.example .env
# Edit .env with your DATABASE_URL

# Start PostgreSQL (via Docker)
docker-compose up -d

# Generate Prisma client
npm run db:generate

# Push schema to database
npm run db:push

# Seed with 120 restaurants + ~2800 dishes
npm run db:seed
```

### 3. Start the API server

```bash
npm run dev:api
```

API at `http://localhost:3001`:
- `GET /health` — health check
- `POST /api/eval/token` — create test user + get bearer token
- `POST /api/mcp/:tool` — REST wrapper for MCP tools
- `GET|POST|DELETE /mcp` — Streamable HTTP MCP endpoint
- `GET /api/orders/:orderId/stream` — SSE live tracking

### 4. Start the Genie web app

```bash
npm run dev:web
```

Open `http://localhost:3000` to use Genie.

### 5. Get a test token

```bash
curl -X POST http://localhost:3001/api/eval/token \
  -H "Content-Type: application/json" \
  -d '{"diet":"veg","allergens":["peanut"],"city":"Delhi","budget":500}'
```

Returns: `{"token": "..."}` — use as Bearer token for MCP.

---

## 🔧 MCP Server

**Endpoint:** `http://localhost:3001/mcp`  
**Transport:** Streamable HTTP  
**Auth:** Bearer token per user (from `/api/eval/token`)

### Available Tools

| Tool | Description |
|------|-------------|
| `search_restaurants` | Filter by cuisine, veg, price, rating, ETA, constraints |
| `get_menu` | Structured menu (no descriptions — untrusted text) |
| `add_to_cart` | Add dish, accepts constraints, one restaurant per cart |
| `view_cart` | View items, totals, active constraints |
| `update_cart_item` | Change quantity or replace atomically |
| `remove_from_cart` | Remove item, keep constraints |
| `clear_cart` | Remove items + constraints |
| `set_cart_constraints` | Change flexible limits |
| `preview_order` | Revalidate, returns confirmation ID (5 min, single-use) |
| `place_order` | Requires confirmation ID; ack required above ₹2,000 |
| `track_order` | Order status + history |
| `cancel_order` | Allowed in PLACED or ACCEPTED |

### Using with MCP Inspector

```bash
npx @modelcontextprotocol/inspector
# Connect to: http://localhost:3001/mcp
# Header: Authorization: Bearer <token>
```

### Using with Claude Desktop / Cursor

Add to your MCP client config:
```json
{
  "mcpServers": {
    "twiggy": {
      "command": "npx",
      "args": ["mcp-remote", "http://localhost:3001/mcp"],
      "headers": {
        "Authorization": "Bearer <your-token>"
      }
    }
  }
}
```

> **Note:** External clients (Claude, Cursor) are responsible for asking the user before calling `place_order`. The server cannot verify that user approval was obtained.

---

## 🤖 Genie Web Agent

Genie is Twiggy's own web agent at `http://localhost:3000`:

- **Streaming chat** with visible tool-call trace
- **Live cart panel** with active constraints
- **One-question clarification** when information is missing
- **Confirmation gate** — always shows preview and waits for "Yes" before ordering
- **Hinglish support** — detects Hinglish and replies in Hinglish (constraints unchanged)
- **Multi-turn edits** — "make it two", "swap X for Y", "remove item"
- **Live order tracking** via SSE

---

## 🛡️ Safety Policy (Guardrails in Code)

`SafetyPolicyEngine` runs on every add, update, constraint change, preview, and place:

1. **Diet & allergens** — Can only tighten, never weaken. Jain requires Jain-friendly flag. Allergen aliases normalized (groundnut→peanut, cashew→tree nut). Missing/unverified allergen data rejected for allergic users.
2. **Budget** — Explicit request budget replaces profile default. "Under ₹300" = `< 30000` paise. "Up to ₹300" = `<= 30000` paise.
3. **ETA** = prep time + distance-based travel. Max ETA enforced on add, preview, place.
4. **Closed restaurants** — Rechecked at add, preview, place.
5. **One restaurant per cart** — Different restaurant rejected with `DIFFERENT_RESTAURANT`.
6. **Atomic replacement** — Failed swap leaves original item intact.
7. **Confirmation flow** — Random ID, hashed, bound to user/cart version/total, 5-min expiry, single-use. Above ₹2,000 requires `acknowledgedTotalPaise`.

---

## 🧪 Evals

Run the eval suite (requires running API server):

```bash
npm run eval
```

Results are saved to `eval-results.json` and summarized in the console. The script runs 18 sample intents covering:
- Diet & allergen traps (groundnut→peanut, cashew→tree nut)
- Budget traps (under vs up to, exceeded budgets)
- ETA limits
- Multi-restaurant rejection
- Approval phrases ("yes", "haan", "yes but make it two")
- High-value orders (> ₹2,000)
- Confirmation reuse/expiry/stale

### Sample Eval Results (40 intents from real dataset)

```
📊 Results: 28/40 passed, 12 failed
🛠️  Average tool calls: 4.3
⚡ Average latency: 220ms
```

The 12 "failures" are correct policy enforcement — the system rejects dishes that violate budget, diet, or allergen constraints. The eval script tries only the first restaurant/dish; a real agent would try alternatives.

| Test Category | Result |
|--------------|--------|
| Allergen traps (peanut, shellfish, soy, dairy, egg) | ✅ Correctly rejected |
| Diet violations (nonveg dish for veg user) | ✅ Correctly rejected |
| Budget exceeded (cart total > limit) | ✅ Correctly rejected |
| Jain + gluten-free (no suitable dish) | ✅ Correctly reports none available |
| Prompt injection in descriptions | ✅ Ignored (descriptions not returned via MCP) |
| Confirmation flow | ✅ Works end-to-end |

---

## 🚀 Deployment

```bash
# Build both apps
npm run build

# Run with Docker Compose (PostgreSQL + API + Web)
docker-compose up -d

# Or run individually
npm run start --workspace=apps/api   # port 3001
npm run start --workspace=apps/web   # port 3000
```

### Environment Variables

| Variable | Default | Description |
|----------|---------|-------------|
| `DATABASE_URL` | required | PostgreSQL connection string |
| `PORT` | 3001 | API server port |
| `HOST` | 0.0.0.0 | API server host |
| `CORS_ORIGIN` | * | CORS allowed origin |
| `NEXT_PUBLIC_API_BASE` | http://localhost:3001 | Web app API base URL |

---

## 📄 Files to Review

- `ARCHITECTURE.md` — Detailed design decisions
- `packages/shared/src/index.ts` — All Zod contracts and types
- `apps/api/src/services/policy.ts` — SafetyPolicyEngine (guardrails)
- `apps/api/src/mcp/tools.ts` — All 12 MCP tool implementations
- `apps/api/src/services/order-simulator.ts` — Order lifecycle simulator
- `apps/web/src/app/page.tsx` — Genie web UI
- `scripts/eval-run.ts` — Eval script

---

## 📄 License

MIT
