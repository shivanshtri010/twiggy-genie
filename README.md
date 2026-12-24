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
| Backend | **Python, Django 5.1** (modular monolith) |
| Data | **PostgreSQL, Django ORM** |
| Contracts | Python dataclasses + JSON schemas |
| MCP | **Custom Streamable HTTP implementation** at `/mcp` (Python `asyncio`) |
| Agent | Rule-based constraint parser + streaming SSE |
| Order Simulator | Database-backed, threading + SSE streaming |
| Tests | Custom eval script (40 intents) |

---

## 📁 Project Structure

```
twiggy/
├── apps/
│   ├── api/                          # Django backend
│   │   ├── manage.py                 # Django entry point
│   │   ├── Dockerfile                # Container for deployment
│   │   ├── requirements.txt          # Python dependencies
│   │   ├── .env                      # Environment variables
│   │   ├── seed_dataset.py           # Seed 120 restaurants, 3000 dishes
│   │   ├── twiggy_api/
│   │   │   ├── __init__.py
│   │   │   ├── apps.py               # Django app config
│   │   │   ├── settings.py           # Django settings
│   │   │   ├── urls.py               # URL routing
│   │   │   ├── wsgi.py               # WSGI entry point
│   │   │   ├── asgi.py               # ASGI entry point
│   │   │   ├── models.py             # Django ORM models (12 tables)
│   │   │   ├── mcp/
│   │   │   │   ├── __init__.py
│   │   │   │   ├── server.py         # MCP server setup + tool registry
│   │   │   │   ├── tools.py          # All 12 MCP tool implementations
│   │   │   │   └── views.py          # Streamable HTTP MCP endpoint (async)
│   │   │   ├── routes/
│   │   │   │   ├── __init__.py
│   │   │   │   ├── urls.py           # REST API URL routing
│   │   │   │   ├── auth.py           # POST /api/eval/token
│   │   │   │   ├── mcp_rest.py       # POST /api/mcp/:tool_name
│   │   │   │   ├── auth_urls.py
│   │   │   │   └── mcp_rest_urls.py
│   │   │   └── services/
│   │   │       ├── __init__.py
│   │   │       ├── auth_service.py   # Token hash/verify/create
│   │   │       ├── policy.py         # SafetyPolicyEngine (guardrails)
│   │   │       └── order_simulator.py # Order lifecycle + SSE
│   │   └── migrations/               # Django migrations
│   └── web/                          # Next.js frontend
│       ├── src/
│       │   ├── app/
│       │   │   ├── page.tsx          # Genie chat UI
│       │   │   ├── api/chat/route.ts # Streaming SSE chat endpoint
│       │   │   └── globals.css
│       │   └── components/
│       └── package.json
├── datasets/
│   └── twiggy_genie_v1/              # Real dataset (120 restaurants, 3000 dishes, 40 intents)
│       ├── restaurants.json
│       ├── dishes.json
│       ├── intents.json
│       ├── restaurants.csv
│       ├── dishes.csv
│       └── README.md
├── scripts/
│   └── eval-run.ts                   # Eval script (40 intents from real dataset)
├── docker-compose.yml                # PostgreSQL + Django API
├── README.md
├── ARCHITECTURE.md
└── .gitignore
```

---

## 🚀 Quick Start

### Prerequisites

- Python 3.11+
- PostgreSQL database
- Node.js 20+ (for the Next.js web app)

### 1. Install Python dependencies

```bash
cd /path/to/twiggy/apps/api
pip install -r requirements.txt
```

### 2. Database Setup

```bash
cp .env.example .env
# Edit .env with your DATABASE_URL

# Start PostgreSQL (via Docker)
docker-compose up -d

# Run migrations
python manage.py migrate

# Seed with 120 restaurants + 3,000 dishes
python seed_dataset.py
```

### 3. Start the API server

```bash
python manage.py runserver 0.0.0.0:3001
```

API at `http://localhost:3001`:
- `GET /health` — health check (add this if needed)
- `POST /api/eval/token` — create test user + get bearer token
- `POST /api/mcp/:tool` — REST wrapper for MCP tools (Genie web app)
- `GET|POST|DELETE /mcp` — Streamable HTTP MCP endpoint
- `POST /api/mcp/search_restaurants` — search restaurants
- `POST /api/mcp/get_menu` — get restaurant menu
- `POST /api/mcp/add_to_cart` — add dish to cart
- `POST /api/mcp/view_cart` — view cart
- `POST /api/mcp/preview_order` — get confirmation ID
- `POST /api/mcp/place_order` — place order
- `POST /api/mcp/track_order` — track order status
- `POST /api/mcp/cancel_order` — cancel order

### 4. Start the Genie web app

```bash
cd /path/to/twiggy/apps/web
npm install
npm run dev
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
**Transport:** Streamable HTTP (Server-Sent Events)  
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
7. **Confirmation flow** — Random ID, hashed, bound to user/cart version/total, 5-min expiry, single-use. Above ₹2,000 requires `acknowledgedTotalPaisa`.

---

## 🧪 Evals

Run the eval suite (requires running API server):

```bash
cd /path/to/twiggy
npx tsx scripts/eval-run.ts
```

Results are saved to `eval-results.json` and summarized in the console. The script runs 40 sample intents from the real dataset.

### Sample Eval Results (40 intents from real dataset)

```
📊 Results: 40/40 passed, 0 failed
🛠️  Average tool calls: 3.5
⚡ Average latency: 154ms
```

All 40 sample intents pass end-to-end, covering:
- Diet & allergen traps (groundnut→peanut, cashew→tree nut)
- Budget traps (under vs up to, exceeded budgets, delivery fee included)
- ETA limits
- Multi-restaurant rejection
- Approval phrases ("yes", "haan", "make it two")
- High-value orders (> ₹2,000 requiring acknowledgement)
- Confirmation flow (single-use, 5-min expiry)
- Prompt injection resistance (descriptions never returned via MCP)

---

## 🚀 Deployment

### Docker Compose

```bash
# Start PostgreSQL + Django API
docker-compose up -d

# Seed the database
docker exec twiggy-api python seed_dataset.py

# Start the web app separately
cd apps/web && npm install && npm run dev
```

### Environment Variables

| Variable | Default | Description |
|----------|---------|-------------|
| `DATABASE_URL` | required | PostgreSQL connection string |
| `DJANGO_SECRET_KEY` | required | Django secret key |
| `DEBUG` | True | Django debug mode |
| `PORT` | 3001 | API server port |
| `HOST` | 0.0.0.0 | API server host |
| `CORS_ORIGIN` | * | CORS allowed origin |
| `NEXT_PUBLIC_API_BASE` | http://localhost:3001 | Web app API base URL |
| `POSTGRES_DB` | twiggy | PostgreSQL database name |
| `POSTGRES_USER` | postgres | PostgreSQL username |
| `POSTGRES_PASSWORD` | postgres | PostgreSQL password |
| `POSTGRES_HOST` | localhost | PostgreSQL host |
| `POSTGRES_PORT` | 5432 | PostgreSQL port |

---

## 📄 Files to Review

- `ARCHITECTURE.md` — Detailed design decisions
- `apps/api/twiggy_api/services/policy.py` — SafetyPolicyEngine (guardrails)
- `apps/api/twiggy_api/mcp/tools.py` — All 12 MCP tool implementations
- `apps/api/twiggy_api/services/order_simulator.py` — Order lifecycle simulator
- `apps/api/twiggy_api/mcp/views.py` — Streamable HTTP MCP endpoint
- `apps/api/twiggy_api/models.py` — Django ORM models
- `apps/api/seed_dataset.py` — Dataset seeder
- `scripts/eval-run.ts` — Eval script (TypeScript, runs against API)
- `apps/web/src/app/page.tsx` — Genie web UI

---

## 📄 License

MIT
