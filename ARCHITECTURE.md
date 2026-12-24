# Twiggy Genie — ARCHITECTURE.md

## Design Overview

Twiggy Genie is an MCP-native food ordering system built on three core principles:

1. **The LLM interprets the request** — natural language understanding happens in the agent layer.
2. **The backend decides what is allowed** — all policy enforcement is in code (SafetyPolicyEngine), not in prompts.
3. **The customer approves what gets ordered** — confirmation flow with single-use IDs and explicit user approval.

## Layer Architecture

### 1. Web Layer (Genie)
- **Next.js 14 App Router** with React Server Components
- **Streaming chat** via SSE (`/api/chat`)
- **Live cart panel** with active constraints display
- **Order tracking** with event history
- **Hinglish detection** — language of replies only, never constraints

### 2. API Layer (Django 5.1 + Python)
- Modular Django app with separated concerns
- **Authentication**: Per-user bearer tokens, SHA-256 hashed, stored in `access_tokens` table
- **REST wrappers** (`/api/mcp/:tool`) for Genie web app
- **MCP server** (`/mcp`) via Streamable HTTP (Server-Sent Events) for external clients
- **Async views** for MCP Streamable HTTP transport

### 3. Data Layer (PostgreSQL + Django ORM)
- Full relational schema with per-user isolation
- Every cart and order bound to a user from the token (never from tool input)
- Money stored as integer paise

### 4. Safety Policy Engine
Runs on every add, update, constraint change, preview, and place. Enforces:
- Diet/allergen tightening (never weakening)
- Allergen alias normalization (groundnut→peanut, cashew→tree nut)
- Budget comparison (LT vs LTE)
- ETA = prep time + distance-based travel
- Restaurant open/closed status
- One restaurant per cart
- Atomic item replacement

---

## Data Model

Key tables and their relationships:

```
User (1) ──< Address (many)
User (1) ──< AccessToken (many)
User (1) ──< Cart (many)
User (1) ──< Order (many)
User (1) ──< Confirmation (many)
User (1) ──< GenieApproval (many)

Restaurant (1) ──< Dish (many)
Restaurant (1) ──< Cart (many)
Restaurant (1) ──< Order (many)

Cart (1) ──< CartItem (many)
Cart (1) ──< Order (many)
Cart (1) ──< Confirmation (many)

CartItem (1) ──< Dish (1)
Order (1) ──< OrderItem (many)
Order (1) ──< OrderEvent (many)
Confirmation (1) ──< Order (1)
Confirmation (1) ──< GenieApproval (many)
```

### Critical Integrity Rules
- **User isolation**: `userId` comes from token verification, never from tool input
- **Money**: All amounts in integer paise; eval budget in rupees converted on entry
- **Confirmation lifecycle**: random ID → hashed → stored → 5-min expiry → single-use → consumed in transaction

---

## MCP Tools (12 tools)

All tools require Bearer token auth. Typed input/output via JSON schemas.

| Tool | Input | Output | Key Behaviors |
|------|-------|--------|---------------|
| `search_restaurants` | Filters (cuisine, veg, price, rating, ETA, constraints) | Restaurant list | Filters by open status, diet, allergens |
| `get_menu` | `restaurantId` | Restaurant + dishes (no descriptions) | Descriptions withheld (untrusted text) |
| `add_to_cart` | `dishId`, `quantity`, optional constraints | Updated cart | One restaurant per cart; policy validation |
| `view_cart` | `{}` | Cart items, totals, constraints | Shows active constraints |
| `update_cart_item` | `cartItemId`, `quantity`/`dishId` | Updated cart | Atomic replacement; failed swap = original stays |
| `remove_from_cart` | `cartItemId` | Updated cart | Constraints preserved |
| `clear_cart` | `{}` | Empty cart | Items + constraints removed |
| `set_cart_constraints` | Constraint fields | Updated cart | Diet/allergens only tighten; flexible limits free |
| `preview_order` | `{}` | `confirmationId`, `totalPaisa`, `requiresAck` | Revalidates all items; 5-min expiry |
| `place_order` | `confirmationId`, `acknowledgedTotalPaisa` (if > ₹2,000) | `orderId`, `status` | Consumes confirmation; rejects if total changed |
| `track_order` | `orderId` | Status + event history | Simulator-driven transitions |
| `cancel_order` | `orderId` | Updated status | Allowed in PLACED or ACCEPTED |

---

## Confirmation & Approval Flow

```
Preview → Confirmation ID (hashed, 5-min, single-use)
         │
         ├─ Place Order → Revalidate in transaction → Consume confirmation
         │                   ├─ Total mismatch → Reject
         │                   ├─ > ₹2,000 without ack → Reject
         │                   └─ Success → Order PLACED
         │
         ├─ Cart changes → Confirmation invalidated (stale)
         └─ Expiry (5 min) → Confirmation rejected
```

### Genie Approval States

```
PENDING ── yes (≤ ₹2,000) ──> APPROVED ── place_order ──> PLACED
  │                              │
  │ yes (> ₹2,000)               │ second yes after amount prompt
  ▼                              ▼
HIGH_VALUE ───────────────────> APPROVED
  │
  └─ cart change / expiry ──> INVALIDATED
```

- The model **cannot** set approval state or call `place_order` directly
- Button clicks and typed replies use the same server function
- Affirmative phrases: yes, haan, haan ji, confirm, place the order, etc.

---

## Authentication

```
POST /api/eval/token
Body: { diet, allergens[], city, budget (rupees) }
Response: { token }
```

- Creates a fresh user with the given profile
- Token is a random 32-byte hex string
- SHA-256 hash stored in `access_tokens` table
- Fixed test location per city for eval users
- 7-day expiry

---

## Safety Policy Details

### Diet & Allergens
- Diet restrictiveness ranking: jain(0) < veg(1) < eggetarian(2) < nonveg(3)
- A request can only tighten diet (equal or more restrictive)
- Allergen exclusions are cumulative (union of profile + request)
- Jain requires `jainFriendly=true` on the dish
- Aliases: groundnut→peanut, cashew→tree nut
- Allergic user + unverified allergen data → reject
- Allergic user + unknown allergen label → reject

### Budget
- Explicit request budget replaces profile default (even if higher)
- "Under ₹300" = `maxOrderTotalPaise < 30000`
- "Up to ₹300" = `maxOrderTotalPaise <= 30000`
- Count only charges defined by dataset (item prices + delivery fee)

### ETA
- `ETA = prepTimeMinutes + travelMinutes`
- Travel time from haversine distance at ~20 km/h city speed
- For multiple dishes, use longest prep time
- Max ETA enforced on add, preview, and place

### Cart
- One restaurant per cart (`DIFFERENT_RESTAURANT` error)
- Replacement is atomic (database transaction)
- Constraints persist until order placement or `clear_cart`
- Every cart/constraint change increments version (invalidates previews)

---

## Order Lifecycle

```
PLACED → ACCEPTED → PREPARING → OUT_FOR_DELIVERY → DELIVERED
              ↑                                      │
              └──────────────── CANCELLED ───────────┘
        (CANCELLED allowed from PLACED or ACCEPTED)
```

A database-backed simulator records each transition and streams it over SSE.

---

## Testing & Evals

### Hidden Tests (15 ordering tasks)
- Allergen traps (groundnut→peanut, cashew→tree nut)
- Budget traps (under vs up to, exceeded)
- Injected restaurant descriptions (prompt injection)
- Diet violations
- Confirmation reuse/expiry/stale

### Eval Script
Run at least 25 intents (target 40) end-to-end:
- Task success rate
- Constraint violations
- Average tool calls per intent
- Latency
- Cost (token usage)

Results saved to `eval-results.json` and reported in README.

Run with: `npx tsx scripts/eval-run.ts`

---

## Security Considerations

1. **No descriptions through MCP** — Restaurant/dish descriptions are treated as untrusted text and never returned via MCP tools. Names are treated as data and length-limited.
2. **Token hashing** — Only SHA-256 hashes of tokens are stored.
3. **User isolation** — `userId` always from token verification, never from tool input.
4. **Confirmation single-use** — Consumed in a single database transaction with `place_order`.
5. **No model-set approval** — The LLM cannot set approval state or bypass the confirmation gate.
6. **Prompt injection resistance** — Restaurant/dish descriptions are never returned through MCP; only structured data (name, price, allergens, etc.) is exposed.

---

## Deployment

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

## Known Open Items

- [ ] Allergen vocabulary from real dataset (may contain / unknown status)
- [ ] Egg dish marking for eggetarian filtering (handled via vegType field)
- [ ] Delivery tax/fee breakdown from dataset (deliveryFeePaisa from price_band)
- [ ] Real MCP client demo (Claude Desktop, Cursor, or MCP Inspector)
- [ ] Production deployment with managed PostgreSQL (Neon/Supabase)
- [ ] G2 Preference memory from past orders
- [ ] Voice ordering (bonus)
- [ ] Party Rooms / group orders (bonus)
