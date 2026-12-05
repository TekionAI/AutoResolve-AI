# AutoResolve AI — Service Parts Shortage Resolver

> **TekQubit 2026 Hackathon — Theme 1**  
> AI agent that detects spare-parts shortages, finds alternative sources, and re-optimises automotive service-bay schedules — all without a human dispatcher.

**Live demo:** https://autoresolve-ai-frontend.onrender.com  
**Backend API:** https://autoresolve-ai-qwfc.onrender.com  
**AI service:** https://autoresolve-ai-service.onrender.com

---

## Table of Contents
1. [Tech stack](#tech-stack)
2. [Architecture overview](#architecture-overview)
3. [Folder & file structure](#folder--file-structure)
4. [Prerequisites](#prerequisites)
5. [Environment variables](#environment-variables)
6. [Run locally with Docker Compose](#run-locally-with-docker-compose)
7. [Run services individually](#run-services-individually)
8. [Seed the database](#seed-the-database)
9. [Roles & demo credentials](#roles--demo-credentials)
10. [Key API routes](#key-api-routes)
11. [CI / CD](#ci--cd)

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
| **MongoDB Atlas** | Primary database (replica set required) |
| **Mongoose** | ODM — schema definitions & change streams |
| **Socket.IO** | Real-time bi-directional events |
| **JWT (httpOnly cookies)** | Stateless authentication |
| **bcryptjs** | Password hashing |
| **Brevo (Sendinblue)** | Transactional email (customer status updates) |
| **node-cron** | Scheduled stall-watcher polling |
| **Joi / express-validator** | Request validation |
| **Jest + Supertest** | 216 unit & integration tests |

### AI Service
| Technology | Purpose |
|------------|---------|
| **Python 3.11** | AI service runtime |
| **FastAPI** | REST API for `/recommend`, `/source`, `/health` endpoints |
| **LangGraph** | ReAct agent orchestration (stateful graph execution) |
| **LangChain** | LLM tool-use abstraction layer |
| **Google Gemini** | Primary LLM (Flash 1.5 / Pro) |
| **OpenAI GPT-4o** | Optional secondary LLM provider |
| **Anthropic Claude** | Optional tertiary LLM provider |
| **Google OR-Tools (CP-SAT)** | Constraint-satisfaction bay scheduler / day planner |
| **Motor** | Async MongoDB driver (read-only agent access) |
| **Pydantic v2** | Request/response schema validation |
| **Uvicorn** | ASGI server |
| **pytest** | 140 unit tests (agent tools, graph nodes, guardrails) |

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
Browser (React + Vite + Tailwind)
        │  REST + Socket.IO
        ▼
Node / Express 5  ──────────────►  FastAPI (Python)
backend (:5000)                    ai-service (:8000)
        │                                │
        │  Mongoose / Change Streams     │  LangGraph ReAct agent
        ▼                                │  Gemini / GPT-4o / Anthropic
  MongoDB Atlas                          │
  (replica set)  ◄───────────────────────┘
```

**System design patterns used**
- Event-driven architecture (Socket.IO change streams)
- Webhook + HMAC-SHA256 signature verification (Tekion ARC)
- Saga pattern (sister-store transfer approval flow)
- Circuit breaker / graceful degradation (`AGENT_ENABLED` flag)
- Optimistic concurrency / version locking (double-booking guard)
- LangGraph ReAct agent with tool use

---

## Folder & file structure

```
AutoResolve-AI/
├── docker-compose.yml          # Spins up all three services + MongoDB
├── .gitignore
├── .github/
│   └── workflows/
│       └── ci-cd.yml           # GitHub Actions: lint → test → deploy
│
├── backend/                    # Node 20 / Express 5
│   ├── server.js               # Entry point; Socket.IO, routes, stall watcher
│   ├── package.json
│   ├── Dockerfile
│   ├── .env.example            # ← copy to .env and fill in
│   ├── config/
│   │   └── db.js               # Mongoose connection + replica-set check
│   ├── controllers/            # One file per domain (repairOrder, vendor, …)
│   ├── middleware/
│   │   ├── authMiddleware.js   # JWT httpOnly cookie verification
│   │   ├── roleMiddleware.js   # Role-based access control
│   │   └── errorHandling.js    # Centralised error handler
│   ├── models/                 # Mongoose schemas
│   │   ├── RepairOrder.js
│   │   ├── Inventory.js
│   │   ├── Parts.js
│   │   ├── Schedule.js
│   │   ├── Recommendation.js
│   │   ├── Vendor.js
│   │   ├── VendorInventory.js
│   │   ├── Technician.js
│   │   ├── ServiceBay.js
│   │   ├── Dealership.js
│   │   ├── ArcEvent.js
│   │   ├── Notification.js
│   │   └── User.js  (+ 7 more)
│   ├── routes/                 # Express routers (one per model/domain)
│   ├── services/               # Business logic layer
│   │   ├── agentService.js     # Calls ai-service; falls back to formula
│   │   ├── sourcingService.js  # FastAPI sourcing plan + OR-Tools scheduler
│   │   ├── arcEventService.js  # Outbound HMAC-signed Tekion ARC events
│   │   ├── customerStatusService.js # SMS/email draft + ARC push
│   │   ├── stallWatcher.js     # Cron: detects stalled repair orders
│   │   ├── realtimeService.js  # Socket.IO emit helpers
│   │   └── (20 more services)
│   ├── scripts/
│   │   ├── seed.js             # Atlas seed — requires --yes flag + team agreement
│   │   ├── simulate.js         # Generates realistic RO activity
│   │   ├── ci-smoke-test.js    # Health-check script used by CI
│   │   └── checkEmail.js       # Verifies Brevo email config
│   └── utils/                  # Shared helpers (callHandler, chatHistory, …)
│
├── ai-service/                 # Python 3.11 / FastAPI
│   ├── main.py                 # FastAPI app; /recommend, /source, /health
│   ├── requirements.txt
│   ├── Dockerfile
│   ├── .env.example            # ← copy to .env and fill in
│   └── agent/
│       ├── graph.py            # LangGraph ReAct agent definition
│       ├── tools.py            # Agent tools (inventory look-up, sourcing, …)
│       ├── planner.py          # OR-Tools day planner (task #36)
│       ├── scheduling.py       # Bay optimisation helpers
│       ├── day_solver.py       # Google OR-Tools CP-SAT solver wrapper
│       ├── rag.py              # Warranty-policy RAG (Gemini embeddings)
│       ├── warranty.py         # Warranty eligibility checks
│       ├── guardrails.py       # Input/output guardrails
│       ├── history.py          # Conversation memory
│       ├── llm.py              # LLM provider abstraction (Gemini/OpenAI/Anthropic)
│       ├── db.py               # Read-only Motor MongoDB client
│       ├── emissions.py        # Carbon-footprint estimation
│       ├── assistant.py        # /ask endpoint handler
│       └── policies/           # Warranty policy documents for RAG
│
├── frontend/                   # React 18 / Vite / Tailwind CSS
│   ├── index.html
│   ├── vite.config.js
│   ├── tailwind.config.js
│   ├── nginx.conf              # Production static-file server config
│   ├── Dockerfile
│   ├── public/
│   │   ├── manifest.webmanifest  # PWA manifest (task #60)
│   │   └── sw.js               # Service worker
│   └── src/
│       ├── main.jsx            # React entry point
│       ├── App.jsx             # Router + auth context
│       ├── index.css           # Tailwind base + custom tokens
│       ├── pages/
│       │   ├── Dashboard.jsx         # Live KPI tiles + bay heatmap
│       │   ├── RepairOrders.jsx      # RO list, create, timeline
│       │   ├── AIDecisionCentre.jsx  # Agent recommendations + approve/reject
│       │   ├── Analytics.jsx         # Charts: parts, schedule efficiency
│       │   ├── Inventory.jsx
│       │   ├── VendorManagement.jsx
│       │   ├── Scheduling.jsx
│       │   ├── Technician.jsx
│       │   ├── DealerGroup.jsx       # Multi-dealer view (#54)
│       │   ├── OpsPanel.jsx          # LLM cost + system health (#56)
│       │   ├── Login.jsx
│       │   └── (more pages)
│       ├── components/         # Shared UI components
│       ├── context/            # React context (auth, socket, data-refresh)
│       ├── hooks/              # Custom hooks
│       ├── services/           # Axios API wrappers
│       └── utils/
│
└── docs/
    └── auth-sessions.md        # Session & token design notes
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

This creates dealerships, service bays, technicians, parts catalogue, vendors, vendor inventory, and sample repair orders with realistic part shortages.

---

## Roles & demo credentials

| Role | What they see |
|------|---------------|
| **Service Advisor** | Create / view repair orders; customer status updates |
| **Parts Manager** | Inventory, vendor management, incoming stock |
| **Workshop Manager** | AI Decision Centre; approve / reject agent recommendations |
| **Dealer Group Manager** | Multi-dealer analytics and cross-store transfers |
| **Admin** | Full access + ops panel (LLM cost, system health) |

Login at the demo URL above. Contact the team for credentials.

---

## Key API routes

| Method | Path | Description |
|--------|------|-------------|
| `POST` | `/api/auth/login` | Sign in; sets httpOnly JWT cookie |
| `GET` | `/api/repair-orders` | List repair orders (role-filtered) |
| `POST` | `/api/sourcing/:id/recommend` | Trigger AI agent for a repair order |
| `POST` | `/api/recommendations/:id/approve` | Approve agent plan |
| `GET` | `/api/kpi/dashboard` | Live KPI metrics |
| `GET` | `/api/health/agent` | Agent availability check |
| `POST` | `/api/webhooks/arc` | Inbound Tekion ARC webhook (HMAC verified) |
| `GET` | `/api/arc-events` | Outbound ARC event log |

---

## CI / CD

GitHub Actions (`.github/workflows/ci-cd.yml`) runs on every push to `main`:

1. **Lint** — ESLint (frontend) + Flake8 (ai-service)
2. **Test** — backend smoke-test against a live Render staging URL
3. **Deploy** — Render auto-deploys on merge to `main`

Render services: `autoresolve-ai-qwfc` (backend), `autoresolve-ai-service` (AI), `autoresolve-ai-frontend` (frontend).
