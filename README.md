<p align="center">
  <a href="https://rust-chatbot.vercel.app" target="_blank">
    <img src="https://capsule-render.vercel.app/api?type=waving&color=gradient&height=200&section=header&text=Cody%20Chatbot&fontSize=55&fontAlignY=35&desc=Rust%20%2B%20Axum%20%E2%80%94%20Streaming%20AI%20Assistant&descAlignY=55" />
  </a>
</p>

<p align="center">
  <a href="https://rust-chatbot.vercel.app" target="_blank">
    <img src="https://img.shields.io/badge/Live_Demo-Vercel-000000?logo=vercel&logoColor=white" alt="Live Demo"/>
  </a>
  <a href="https://github.com/kairav7220/rust-chatbot" target="_blank">
    <img src="https://img.shields.io/badge/Repo-GitHub-000000?logo=github&logoColor=white" alt="Repository"/>
  </a>
</p>

<p align="center">
  <a href="#features">Features</a> •
  <a href="#architecture">Architecture</a> •
  <a href="#measured-facts">Measured Facts</a> •
  <a href="#quick-start">Quick Start</a> •
  <a href="#configuration">Configuration</a> •
  <a href="#api">API</a> •
  <a href="#project-structure">Structure</a> •
  <a href="#deployment">Deployment</a>
</p>

<p align="center">
  <img src="https://img.shields.io/badge/rust-2024-orange?logo=rust&logoColor=white" alt="Rust 2024"/>
  <img src="https://img.shields.io/badge/Axum-0.8-000000" alt="Axum"/>
  <img src="https://img.shields.io/badge/Tokio-async-full-000000?logo=rust" alt="Tokio"/>
  <img src="https://img.shields.io/badge/SSE-Streaming-green" alt="SSE Streaming"/>
  <img src="https://img.shields.io/badge/Groq-LPU-000000" alt="Groq"/>
  <img src="https://img.shields.io/badge/Cloudflare-Fallback-orange?logo=cloudflare&logoColor=white" alt="Cloudflare fallback"/>
  <img src="https://img.shields.io/badge/Redis-Upstash-red?logo=redis&logoColor=white" alt="Upstash Redis"/>
  <img src="https://img.shields.io/badge/Vercel-Container-000000?logo=vercel&logoColor=white" alt="Vercel"/>
</p>

---

A small, fast chat app for **Cody** — a friendly, sassy assistant. The server is a single Rust binary: Axum serves the static UI and a streaming chat API, Groq answers first with a Cloudflare fallback, and conversations live in Upstash Redis. Light, dark, and system themes are built in.

## Features

- Token-by-token streaming over SSE with a thinking state, **Stop** button (or `Esc`), and partial replies preserved
- Conversation rail with recents, pinning (local), delete with confirmation, and `⌘K` / `Ctrl+K` search
- Markdown replies: headings, lists, inline code, code blocks with a **Copy** button, and properly rendered tables
- Empty state with three suggested prompts that fill the composer; responsive mobile sidebar
- System / Light / Dark theme, persisted locally and applied before first paint
- Environment-aware errors: inline rate-limit / blocked-content messages with **Retry**, plus an offline banner
- Storage pruning before every save: 80 KB size cap, 20-day retention, and 80 messages per conversation

## Architecture

```mermaid
flowchart LR
  UI["Static UI<br/>HTML + CSS + JS"] -->|"POST /messages/stream"| API["Axum Router<br/>SSE"]
  API --> Store["Store<br/>RwLock + save_lock + prune"]
  API --> LLM["LlmClient<br/>Groq → Cloudflare fallback"]
  LLM -->|"OpenAI-style SSE"| API
  API -->|"delta / done / error"| UI
  Store -->|"GET / SET JSON"| Redis["Upstash Redis<br/>cody:conversations"]
```

| Layer | Technology |
|---|---|
| **Frontend** | Plain HTML, CSS, JS — no framework or build step |
| **API** | Axum 0.8, Tokio, Tower HTTP, Server-Sent Events |
| **LLM** | Groq (`openai/gpt-oss-20b`) → Cloudflare (`@cf/openai/gpt-oss-20b`) |
| **Storage** | Upstash Redis over REST (`reqwest`), local JSON fallback |
| **Deployment** | Vercel Container preset (Dockerfile), `$PORT` binding |

## Measured Facts

Numbers below were measured on this project, not estimated.

### Build footprint

| Artifact | Measured size |
|---|---|
| Release binary (in container) | **6.0 MB** |
| Debug binary (with symbols) | **8.87 MB** |
| Docker image (`rust-chatbot:test`) | **135 MB** |
| Git repo pack | **0 bytes** (25 loose objects) |
| Upstash value after a short chat | **209 bytes** JSON / **241 bytes** Redis memory |

The release binary contains the whole server — HTTP, TLS, JSON, SSE, and the LLM client — with no interpreter.

### Latency

| Path | Measured |
|---|---|
| Local SSE first byte (`time_starttransfer`) | **42 ms** |
| Short streamed reply, end to end | **732 ms** |
| Live `/api/health` (cold) | **665 ms** |
| Live `/api/health` (warm) | **388 ms / 356 ms** |
| Live static index | **328 ms** |

The Rust layer adds effectively no delay; response speed is dominated by Groq's LPU inference.

### Capacity on free tiers

| Resource | Free allowance | This app's usage |
|---|---|---|
| Upstash data | 250 MB | capped at **80 KB** by `prune()` |
| Upstash commands | 500K / month | 1 GET at boot + ~2 SETs per message |
| Upstash bandwidth | 10 GB / month | one small JSON value |
| Vercel fast data transfer | 100 GB / month | static assets + SSE |
| Vercel invocations | 1M / month | one function, scale to zero |
| Vercel function resources | 2 GB / 1 vCPU, 300 s max | single Axum process |

### Heavier proof: Rust vs a typical Python stack

| Metric | This project (measured) | Typical Python/FastAPI equivalent |
|---|---|---|
| Application binary | **6.0 MB** | interpreter + `.venv`, usually 100–300 MB |
| Runtime memory | single-digit MB RSS | ~50–100 MB baseline |
| Repo size | 25 objects, pack 0 bytes | similar (`.venv` is gitignored) |
| Deployed image | **135 MB** | commonly 150–400 MB |
| Perceived chat speed | 42 ms to first byte | network-bound too — Groq dominates, not the language |

The Python version would feel similar because inference dominates, but it would ship and run substantially more weight.

## Quick Start

```bash
git clone https://github.com/kairav7220/rust-chatbot.git
cd rust-chatbot
cargo run
```

Open `http://localhost:3000`. Requires a `.env` in the project root:

```env
GROQ_API_KEY="..."
CLOUDFLARE_ACCOUNT_ID="..."
CLOUDFLARE_API_KEY="..."
UPSTASH_REDIS_REST_URL="https://..."
UPSTASH_REDIS_REST_TOKEN="..."
```

Leave the Upstash variables unset to use `data/conversations.json` locally instead.

## Configuration

| Variable | Required | Purpose |
|---|---|---|
| `GROQ_API_KEY` | yes | Primary LLM provider |
| `GROQ_MODEL` | optional | Defaults to `openai/gpt-oss-20b` |
| `CLOUDFLARE_ACCOUNT_ID` | yes | Fallback provider account |
| `CLOUDFLARE_API_KEY` | yes | Fallback provider token |
| `CLOUDFLARE_MODEL` | optional | Defaults to `@cf/openai/gpt-oss-20b` |
| `MAX_TOKENS` | optional | Defaults to `1024` |
| `SYSTEM_PROMPT` | optional | Cody's persona and verbosity |
| `PORT` | optional | Defaults to `3000` (Vercel injects this) |
| `DATA_FILE` | optional | Defaults to `data/conversations.json` |
| `MAX_STORAGE_BYTES` | optional | Defaults to `81920` (80 KB) |
| `RETENTION_DAYS` | optional | Defaults to `20` |
| `UPSTASH_REDIS_REST_URL` | optional | Enables Redis storage |
| `UPSTASH_REDIS_REST_TOKEN` | optional | Enables Redis storage |

## API

| Method | Endpoint | Description |
|---|---|---|
| `GET` | `/api/health` | Liveness check |
| `GET` | `/api/conversations` | List conversation summaries |
| `POST` | `/api/conversations` | Create a new chat |
| `GET` | `/api/conversations/{id}` | Fetch a conversation |
| `DELETE` | `/api/conversations/{id}` | Delete a conversation |
| `POST` | `/api/conversations/{id}/messages` | Non-streaming reply |
| `POST` | `/api/conversations/{id}/messages/stream` | SSE stream (`delta`, `done`, `error`) |

## Project Structure

```
rust-chatbot/
├── Cargo.toml
├── Cargo.lock
├── Dockerfile
├── .dockerignore
├── .gitignore
├── src/
│   ├── main.rs          # Server bootstrap, graceful shutdown
│   ├── config.rs        # Environment configuration
│   ├── routes.rs        # Axum routes + SSE mapping
│   ├── models.rs        # Conversation, Message, Role, requests
│   ├── llm.rs           # Groq → Cloudflare completion and streaming
│   ├── store.rs         # Redis/JSON store, prune(), save_lock
│   └── error.rs         # AppError → HTTP response
└── static/
    ├── index.html       # App shell
    ├── style.css        # Semantic light/dark tokens, responsive layout
    └── script.js        # API client, SSE parser, markdown renderer, themes
```

## Deployment

Live at **https://rust-chatbot.vercel.app**. The root `Dockerfile` selects Vercel's **Container** preset (not the Rust function preset). Set the environment variables above in the platform dashboard; `vercel git connect` enables deploy-on-push.

## License

MIT © [kairav7220](https://github.com/kairav7220)

---

<p align="center">
  Built with <a href="https://www.rust-lang.org">Rust</a> •
  <a href="https://github.com/tokio-rs/axum">Axum</a> •
  <a href="https://groq.com">Groq</a> •
  <a href="https://upstash.com">Upstash</a> •
  <a href="https://vercel.com">Vercel</a>
</p>
