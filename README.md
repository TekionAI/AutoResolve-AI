# AutoResolve AI — Service Parts Shortage Resolver

> **TekQubit 2026 Hackathon — Theme 1**  
> AI agent that detects spare-parts shortages, finds alternative sources, and re-optimises automotive service-bay schedules — all without a human dispatcher.

**Live demo:** https://autoresolve-ai-qwfc.onrender.com                                                                                                     
**Backend API:** https://autoresolve-ai-backend.onrender.com                                                                                                                                                                                                 **AI service:** https://autoresolve-ai-service.onrender.com

> Demo login credentials are provided separately in `DEMO_CREDENTIALS.txt` (included in the submission zip).

---

## Table of Contents
1. [Features](#features)
2. [Tech stack](#tech-stack)
3. [Architecture overview](#architecture-overview)
4. [Folder & file structure](#folder--file-structure)
5. [Prerequisites](#prerequisites)
6. [Environment variables](#environment-variables)
7. [Run locally with Docker Compose](#run-locally-with-docker-compose)
8. [Run services individually](#run-services-individually)
9. [Seed the database](#seed-the-database)
10. [Roles & demo credentials](#roles--demo-credentials)
11. [Key API routes](#key-api-routes)
12. [Tests](#tests)
13. [CI / CD](#ci--cd)

---

## Features

### AI Agent & Decision Engine
- **LangGraph ReAct agent** — stateful graph execution with tool use; detects stalled repair orders, queries inventory, sources alternatives, and builds a rescue plan autonomously
- **Multi-LLM support** — Google Gemini Flash/Pro (primary), OpenAI GPT-4o, and Anthropic Claude as configurable providers via `AGENT_PROVIDER` env var
- **Google OR-Tools CP-SAT solver** — constraint-satisfaction bay scheduler that re-optimises the entire workshop day plan in under 2 seconds
- **Human-in-the-loop approval** — Workshop Manager reviews and approves/rejects every agent recommendation before execution
- **AI guardrails** — input/output validation, hallucination detection, scope enforcement, and safety checks (43/43 agent + guardrail tests passing)
- **Formula fallback** — `AGENT_ENABLED=false` falls back to deterministic rule engine; zero downtime if the AI service is unavailable

### Repair Order Management
- Full repair order lifecycle — create, assign, track, complete
- Real-time stall detection via `node-cron` polling — flags orders that haven't moved in configurable time windows
- RO timeline view with status history
- Priority scoring (CO₂ emissions, urgency, outage risk)
- Sister-store transfer approval saga pattern — multi-step transfer with SAGA rollback on rejection

### Inventory & Parts
- Parts catalogue with cross-reference lookup (`PartCrossReference` model)
- Live inventory levels per dealership
- Incoming stock receiving workflow with ETA tracking
- Vendor management — multiple vendors per part, scoring by lead time / cost / reliability
- Vendor inventory levels synced per vendor

### Scheduling & Bay Management
- Live Gantt chart — service bay utilisation view with Socket.IO real-time updates
- OR-Tools CP-SAT day planner — reassigns jobs across bays respecting technician skills and bay types
- Stall event log — full audit trail of every scheduling intervention
- Pre-flight checks before agent runs (data consistency validation)

### Analytics & Dashboards
- **Dashboard** — live KPI tiles: open ROs, stalled ROs, bay utilisation, parts shortages
- **Analytics** — bay efficiency charts, parts trend charts, schedule efficiency over time (Recharts)
- **Group Dashboard** — multi-dealer analytics and cross-store transfer visibility
- **Ops Panel** — LLM cost tracking, token usage, system health, agent enable/disable toggle
- **ARC Event Log** — full outbound Tekion ARC event audit trail

### Tekion ARC Integration
- Inbound webhook handler with **HMAC-SHA256** signature verification
- Outbound ARC events (APIs #44, #45, #49, #50, #52, #54, #58)
- Pre-flight validation before every ARC call
- Full ARC event audit log with retry status

### Auth & User Management
- **JWT httpOnly cookies** — stateless, XSS-safe authentication
- **bcryptjs** password hashing
- **RBAC** — 5 roles with granular route-level middleware
- Revoked token store (logout invalidation)
- Email verification flow (`VerifyEmail` page)
- User management admin panel

### Frontend
- **Progressive Web App (PWA)** — installable, offline shell via service worker
- **Real-time updates** — Socket.IO for live dashboard tiles, Gantt chart, and notifications
- **Customer Status** page — send status updates to customers
- **Technician Dashboard** — tech-specific job queue and check-in/out
- Responsive design with Tailwind CSS

### Security
- HMAC-SHA256 webhook verification
- JWT httpOnly cookies (no localStorage tokens)
- Role-based access control on every route
- Secrets managed via `.env` (never committed)
- AI output guardrails prevent hallucinated part numbers or unsafe actions

### Testing
- **30 backend test suites** — 195+ unit & integration tests (Jest + Supertest)
- **AI service tests** — 116 pytest tests (agent tools, graph nodes, guardrails, planner)
- **43/43 agent scenario + guardrail tests** passing
- Covers: auth sessions, ARC webhooks, KPI, scheduling, stall watcher, sourcing scoring, sister-store transfers, vendor slip stories, group dashboard, simulation, seed data

---

## Tech stack

### Frontend
| Technology | Purpose |
|------------|---------|
| **React 18** | UI component framework |
| **Vite** | Build tool & dev server (HMR) |
| **Tailwind CSS** | Utility-first styling |
| **React Router v6** | Client-side routing |
| **Socket.IO Client** | Real-time updates (live Gantt, KPI tiles) |
| **Axios** | HTTP API client |
| **Recharts** | Analytics charts (bay utilisation, parts trends) |
| **React Context API** | Auth, socket, and data-refresh state |
| **Nginx** | Static file server for production Docker image |
| **PWA (service worker)** | Offline shell + installable app |

### Backend
| Technology | Purpose |
|------------|---------|
| **Node.js 20 LTS** | JavaScript runtime |
| **Express 5** | HTTP server & routing |
| **MongoDB Atlas** | Primary database (replica set required for change streams) |
| **Mongoose** | ODM — schema definitions & change streams |
| **Socket.IO** | Real-time bi-directional events |
| **JWT (httpOnly cookies)** | Stateless, XSS-safe authentication |
| **bcryptjs** | Password hashing |
| **Brevo (Sendinblue)** | Transactional email (customer status updates) |
| **node-cron** | Scheduled stall-watcher polling |
| **Joi / express-validator** | Request validation |
| **Jest + Supertest** | 195+ unit & integration tests across 30 suites |

### AI Service
| Technology | Purpose |
|------------|---------|
| **Python 3.11** | AI service runtime |
| **FastAPI** | REST API — `/recommend`, `/source`, `/ask`, `/health` |
| **LangGraph** | ReAct agent orchestration (stateful graph execution) |
| **LangChain** | LLM tool-use abstraction layer |
| **Google Gemini** | Primary LLM (Flash 1.5 / Pro) |
| **OpenAI GPT-4o** | Optional secondary LLM provider |
| **Anthropic Claude** | Optional tertiary LLM provider |
| **Google OR-Tools (CP-SAT)** | Constraint-satisfaction bay scheduler / day planner |
| **Motor** | Async MongoDB driver (read-only agent access) |
| **Pydantic v2** | Request/response schema validation |
| **Uvicorn** | ASGI server |
| **pytest** | 116 unit tests (agent tools, graph nodes, guardrails, planner) |

### Infrastructure & DevOps
| Technology | Purpose |
|------------|---------|
| **Docker + Docker Compose** | Local multi-service orchestration |
| **Render** | Cloud hosting (three separate web services) |
| **GitHub Actions** | CI/CD — lint → test → auto-deploy on push to `main` |
| **ESLint** | JavaScript/JSX linting (frontend) |
| **Flake8** | Python linting (ai-service) |
| **HMAC-SHA256** | Tekion ARC webhook signature verification |

---

## Architecture overview

```
Browser (React + Vite + Tailwind + PWA)
        │  REST + Socket.IO
        ▼
Node / Express 5  ──────────────►  FastAPI (Python 3.11)
backend (:5000)                    ai-service (:8000)
        │                                │
        │  Mongoose / Change Streams     │  LangGraph ReAct agent
        ▼                                │  OR-Tools CP-SAT solver
  MongoDB Atlas                          │  Gemini / GPT-4o / Claude
  (replica set)  ◄───────────────────────┘
        │
        └──► Socket.IO  ──► Browser (live tiles, Gantt)
```

**System design patterns**
- Event-driven architecture (Socket.IO + MongoDB change streams)
- Webhook + HMAC-SHA256 signature verification (Tekion ARC)
- Saga pattern (sister-store transfer approval flow)
- Circuit breaker / graceful degradation (`AGENT_ENABLED` flag)
- Optimistic concurrency / version locking (double-booking guard)
- LangGraph ReAct agent with structured tool use
- Pre-flight validation before every ARC API call

---

## Folder & file structure

```
AutoResolve-AI/
├── docker-compose.yml              # Spins up all three services + MongoDB
├── .gitignore
├── .github/
│   └── workflows/
│       └── ci-cd.yml               # GitHub Actions: lint → test → deploy
│
├── backend/                        # Node 20 / Express 5
│   ├── server.js                   # Entry point; Socket.IO, routes, stall watcher
│   ├── package.json
│   ├── Dockerfile
│   ├── .env.example                # ← copy to .env and fill in
│   ├── config/
│   │   └── db.js                   # Mongoose connection + replica-set check
│   ├── controllers/                # One file per domain
│   ├── middleware/
│   │   ├── authMiddleware.js       # JWT httpOnly cookie verification
│   │   ├── roleMiddleware.js       # Role-based access control
│   │   └── errorHandling.js       # Centralised error handler
│   ├── models/                     # Mongoose schemas (19 models)
│   │   ├── RepairOrder.js
│   │   ├── Inventory.js
│   │   ├── Parts.js / PartCrossReference.js
│   │   ├── Schedule.js / ServiceBay.js
│   │   ├── Recommendation.js
│   │   ├── Vendor.js / VendorInventory.js
│   │   ├── Technician.js
│   │   ├── Dealership.js
│   │   ├── ArcEvent.js / WebhookEvent.js
│   │   ├── Notification.js
│   │   ├── IncomingStock.js
│   │   ├── StallEvent.js
│   │   ├── PreflightRun.js
│   │   ├── RevokedToken.js
│   │   └── User.js
│   ├── routes/                     # 25 Express routers
│   ├── services/                   # Business logic layer
│   │   ├── agentService.js         # Calls ai-service; falls back to formula
│   │   ├── sourcingService.js      # FastAPI sourcing plan + OR-Tools scheduler
│   │   ├── arcEventService.js      # Outbound HMAC-signed Tekion ARC events
│   │   ├── customerStatusService.js
│   │   ├── stallWatcher.js         # Cron: detects stalled repair orders
│   │   ├── realtimeService.js      # Socket.IO emit helpers
│   │   └── (20+ more services)
│   ├── scripts/
│   │   ├── seed.js                 # Atlas seed — requires --yes flag + team agreement
│   │   ├── simulate.js             # Generates realistic RO activity
│   │   ├── ci-smoke-test.js        # Health-check script used by CI
│   │   └── checkEmail.js           # Verifies Brevo email config
│   ├── simulation/                 # Dealership-week simulator (seed #42)
│   ├── tests/                      # 30 test suites (Jest + Supertest)
│   └── utils/                      # Shared helpers
│
├── ai-service/                     # Python 3.11 / FastAPI
│   ├── main.py                     # FastAPI app; /recommend, /source, /ask, /health
│   ├── requirements.txt
│   ├── Dockerfile
│   ├── .env.example                # ← copy to .env and fill in
│   └── agent/
│       ├── graph.py                # LangGraph ReAct agent definition
│       ├── tools.py                # Agent tools (inventory look-up, sourcing, …)
│       ├── planner.py              # OR-Tools day planner
│       ├── day_solver.py           # Google OR-Tools CP-SAT solver wrapper
│       ├── assistant.py            # /ask endpoint — conversational AI
│       ├── assistant_tools.py      # Tools available to the assistant
│       ├── guardrails.py           # Input/output guardrails
│       ├── rag.py                  # Warranty-policy RAG (Gemini embeddings)
│       ├── warranty.py             # Warranty eligibility checks
│       ├── emissions.py            # Carbon-footprint estimation
│       ├── history.py              # Conversation memory
│       ├── llm.py                  # LLM provider abstraction
│       ├── scheduling.py           # Bay optimisation helpers
│       ├── db.py                   # Read-only Motor MongoDB client
│       └── policies/               # Warranty policy documents for RAG
│
├── frontend/                       # React 18 / Vite / Tailwind CSS
│   ├── index.html
│   ├── vite.config.js
│   ├── tailwind.config.js
│   ├── nginx.conf                  # Production static-file server
│   ├── Dockerfile
│   ├── public/
│   │   ├── manifest.webmanifest    # PWA manifest
│   │   └── sw.js                   # Service worker (offline shell)
│   └── src/
│       ├── pages/
│       │   ├── Dashboard.jsx             # Live KPI tiles + bay heatmap
│       │   ├── RepairOrders.jsx          # RO list, create, timeline
│       │   ├── AIDecisionCentre.jsx      # Agent recommendations + approve/reject
│       │   ├── Scheduling.jsx            # Gantt chart + bay scheduler
│       │   ├── Analytics.jsx             # Charts: parts, schedule efficiency
│       │   ├── Inventory.jsx             # Parts inventory management
│       │   ├── Parts.jsx                 # Parts catalogue
│       │   ├── Vendors.jsx               # Vendor management
│       │   ├── Receiving.jsx             # Incoming stock workflow
│       │   ├── TechnicianDashboard.jsx   # Tech job queue + check-in/out
│       │   ├── CustomerStatus.jsx        # Customer status updates
│       │   ├── GroupDashboard.jsx        # Multi-dealer analytics
│       │   ├── Dealerships.jsx           # Dealership management
│       │   ├── ArcEventLog.jsx           # ARC event audit trail
│       │   ├── OpsPanel.jsx              # LLM cost + system health
│       │   ├── Users.jsx                 # User management (admin)
│       │   ├── Register.jsx              # User registration
│       │   ├── VerifyEmail.jsx           # Email verification
│       │   └── Login.jsx
│       ├── components/             # Shared UI components
│       ├── context/                # Auth, socket, data-refresh context
│       ├── hooks/                  # Custom React hooks
│       ├── services/               # Axios API wrappers
│       └── utils/
│
└── docs/
    └── auth-sessions.md            # Session & token design notes
```

---

## Prerequisites

| Tool | Version |
|------|---------|
| Node.js | 20 LTS |
| Python | 3.11+ |
| Docker + Docker Compose | 24+ |
| MongoDB | Atlas free tier (or local replica set) |

---

## Environment variables

### `backend/.env`
Copy `backend/.env.example` → `backend/.env` and fill in:

| Variable | Description |
|----------|-------------|
| `MONGODB_URI` | Atlas connection string (replica set required for change streams) |
| `JWT_SECRET` | Random 64-char string |
| `AI_SERVICE_URL` | `http://ai-service:8000` (Docker) or `http://127.0.0.1:8000` (local) |
| `AI_SERVICE_KEY` | Shared secret — must match `ai-service/.env` |
| `AGENT_ENABLED` | `true` to use the LangGraph agent; `false` for formula fallback |
| `BREVO_API_KEY` | Transactional email (optional for local dev) |
| `ARC_OUTBOUND_URL` | Tekion ARC inbound endpoint for outbound events |
| `ARC_OUTBOUND_SECRET` | HMAC signing secret for outbound events |
| `ARC_WEBHOOK_SECRET` | Secret for verifying incoming ARC webhooks |

### `ai-service/.env`
Copy `ai-service/.env.example` → `ai-service/.env` and fill in:

| Variable | Description |
|----------|-------------|
| `MONGODB_URI` | Same Atlas URI as backend (read-only access) |
| `AI_SERVICE_KEY` | Must match backend |
| `GEMINI_API_KEY` | Google AI Studio key (free tier works) |
| `ANTHROPIC_API_KEY` | Optional — Anthropic Claude |
| `OPENAI_API_KEY` | Optional — OpenAI GPT-4o |
| `AGENT_PROVIDER` | `gemini` / `anthropic` / `openai` (auto-detected if not set) |

---

## Run locally with Docker Compose

```bash
# 1. Clone
git clone https://github.com/TekionAI/AutoResolve-AI.git
cd AutoResolve-AI

# 2. Create env files
cp backend/.env.example  backend/.env
cp ai-service/.env.example ai-service/.env
# Fill in MONGODB_URI, JWT_SECRET, AI_SERVICE_KEY, GEMINI_API_KEY (minimum)

# 3. Start all services
docker compose up --build

# Services:
#   Frontend  → http://localhost:5173
#   Backend   → http://localhost:5000
#   AI service→ http://localhost:8000
```

---

## Run services individually

```bash
# Backend
cd backend
npm install
node server.js          # or: npm run dev (nodemon)

# AI service
cd ai-service
python -m venv .venv && source .venv/bin/activate   # Windows: .venv\Scripts\activate
pip install -r requirements.txt
uvicorn main:app --reload --port 8000

# Frontend
cd frontend
npm install
npm run dev             # → http://localhost:5173
```

---

## Seed the database

> ⚠️ Seeding writes to Atlas. Run only with the full team's agreement.

```bash
cd backend
node scripts/seed.js --yes
```

This creates dealerships, service bays, technicians, parts catalogue, vendors, vendor inventory, and sample repair orders with realistic part shortages. Uses seed `#42` — 20-week dealership simulation with 3,120 repair orders across 428 stalls.

---

## Roles & demo credentials

| Role | What they see |
|------|---------------|
| **Service Advisor** | Create / view repair orders; customer status updates |
| **Parts Manager** | Inventory, vendor management, incoming stock receiving |
| **Workshop Manager** | AI Decision Centre; approve / reject agent recommendations; scheduling |
| **Dealer Group Manager** | Multi-dealer analytics and cross-store transfer visibility |
| **Admin** | Full access + ops panel (LLM cost, system health, user management) |

> Login credentials are provided in `DEMO_CREDENTIALS.txt` (included with the submission).  
> Live demo: https://autoresolve-ai-frontend.onrender.com

---

## Key API routes

| Method | Path | Description |
|--------|------|-------------|
| `POST` | `/api/auth/login` | Sign in; sets httpOnly JWT cookie |
| `POST` | `/api/auth/logout` | Revokes token |
| `GET` | `/api/repair-orders` | List repair orders (role-filtered) |
| `POST` | `/api/sourcing/:id/recommend` | Trigger AI agent for a repair order |
| `POST` | `/api/recommendations/:id/approve` | Approve agent plan |
| `POST` | `/api/recommendations/:id/reject` | Reject agent plan |
| `GET` | `/api/kpi/dashboard` | Live KPI metrics |
| `GET` | `/api/kpi/group` | Multi-dealer group KPI |
| `GET` | `/api/health/agent` | Agent availability check |
| `POST` | `/api/webhooks/arc` | Inbound Tekion ARC webhook (HMAC verified) |
| `GET` | `/api/arc-events` | Outbound ARC event log |
| `GET` | `/api/schedule` | Current bay schedule |
| `POST` | `/api/schedule/optimise` | Trigger OR-Tools bay re-optimisation |
| `GET` | `/api/incoming-stock` | Incoming stock queue |
| `POST` | `/api/assistant` | Conversational AI assistant |
| `GET` | `/api/preflight` | Pre-flight system check |
| `GET` | `/api/ops` | Ops panel — LLM cost + system health |

---

## Tests

| Suite | Technology | Tests |
|-------|-----------|-------|
| Backend (30 suites) | Jest + Supertest | 195+ |
| AI service | pytest | 116 |
| Agent + guardrails | pytest | 43/43 ✅ |
| **Total** | | **354+** |

Key backend test suites: `authSession`, `agentService`, `arcEvents`, `arcWebhook`, `kpi`, `scheduling`, `stallWatcher`, `sourcingScoring`, `sisterStores`, `transfer`, `groupDashboard`, `simulation`, `seedData`, `vendorSlipStory`, `dayPlanSlots`, `roTimeline`, `preflight`, `opsPanel`, `customerStatus`, `realtime`

```bash
# Run backend tests
cd backend && npm test

# Run AI service tests
cd ai-service && pytest
```

---

## CI / CD

GitHub Actions (`.github/workflows/ci-cd.yml`) runs on every push to `main`:

1. **Lint** — ESLint (frontend) + Flake8 (ai-service)
2. **Test** — backend smoke-test against a live Render staging URL
3. **Deploy** — Render auto-deploys on merge to `main`

Render services: `autoresolve-ai-qwfc` (backend), `autoresolve-ai-service` (AI), `autoresolve-ai-frontend` (frontend).
