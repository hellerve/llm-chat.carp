# carp chat

A streaming LLM chat app built with the Carp [web](https://github.com/carpentry-org/web) and [llm](https://github.com/carpentry-org/llm) libraries, with [SQLite](https://github.com/carpentry-org/orm) persistence. Tokens stream to the browser over WebSocket as the model generates them. Conversations are saved and listed in a sidebar.

Supports reasoning models (Ollama's `thinking` field) with a collapsible thinking trace in the UI.

## Prerequisites

- [Carp](https://github.com/carp-lang/Carp) compiler
- An LLM backend: either [Ollama](https://ollama.ai) running locally, or a [vLLM](https://github.com/vllm-project/vllm) server (anything with an OpenAI-compatible API works)
- Node.js (for building the frontend)

## Setup

Build the frontend:

```
cd frontend
npm install
npm run build
cd ..
```

Build and run the server:

```
carp -b server.carp
./out/Untitled
```

Open http://localhost:3000.

## Configuration

Edit the constants at the top of `server.carp`:

| Variable | Default | Description |
|----------|---------|-------------|
| `*provider*` | `"ollama"` | Either `"ollama"` or `"vllm"` |
| `*ollama-url*` | `http://localhost:11434` | Ollama API base URL (used when provider is `"ollama"`) |
| `*vllm-url*` | `http://localhost:8000` | vLLM server base URL (used when provider is `"vllm"`) |
| `*vllm-api-key*` | `""` | API key for vLLM if the server requires one |
| `*default-model*` | `llama3` | Model name when the client doesn't specify one (frontend defaults to `gpt-oss:20b`) |
| `*max-tokens*` | `1024` | Maximum tokens per response |
| `*temperature*` | `0.7` | Sampling temperature |

The model can also be changed in the UI header. For vLLM you'll typically use a fully qualified name like `openai/gpt-oss-120b`.

Conversations are stored in `chats.db` (SQLite) next to the binary.

## REST endpoints

| Method | Path | Description |
|--------|------|-------------|
| `GET` | `/api/chats` | List all chats (id, title) |
| `GET` | `/api/chats/:id` | Load a chat with full message history |
| `DELETE` | `/api/chats/:id` | Delete a chat |

## WebSocket protocol

The client sends JSON messages to `/ws/chat`:

```json
{
  "messages": [
    {"role": "system", "content": "..."},
    {"role": "user", "content": "..."}
  ],
  "model": "gpt-oss:20b",
  "provider": "ollama",
  "host": "http://otherbox:11434",
  "chat_id": 1
}
```

`chat_id` is optional. Omit it to create a new chat; include it to continue an existing one. The server echoes back the `chat_id` in the `done` message (useful for capturing the id of a newly created chat).

`provider` (`"ollama"` or `"vllm"`) and `host` are also optional and let the client pick the LLM backend per request, overriding the `*provider*`/`*ollama-url*`/`*vllm-url*` defaults in `server.carp`. Omit them (or send empty strings) to use the configured defaults. The frontend exposes both in the header so you can route to another host without rebuilding. The `*vllm-api-key*` stays server-side and is never taken from the request.

The server responds with a stream of JSON frames:

| Type | Fields | Description |
|------|--------|-------------|
| `token` | `content` | A content token from the model |
| `thinking` | `content` | A reasoning token (thinking models only) |
| `done` | `output_tokens`, `chat_id` | Generation complete; `chat_id` identifies the persisted chat |
| `error` | `message` | Something went wrong |

Tokens are sent immediately via direct socket writes (`WebSocket.send-now`), not queued in the outbox, so they arrive as the model generates them.

## Architecture notes

The server is single-threaded. When a chat request comes in, the handler blocks on `LlmStream.poll` while the model generates. Each token is written directly to the socket (via `WebSocket.send-now`) rather than queued in the outbox, so the browser sees tokens as they arrive. The tradeoff: while a generation is in flight, other connections (new WebSocket opens, chat-list fetches, static file serves) wait. For a single-user local app this is fine; for anything else it would need threading.

Conversation state lives on the client. Every request sends the full message history. The server appends the new assistant reply and writes the whole array back as a JSON blob in the `messages` column. That blob shape is forced by the ORM being single-table — no foreign keys, no joins.

Thinking tokens are streamed but not persisted. The saved history is just user/assistant content, which matches what you'd feed back to the model on the next turn.

## Library stack

Direct dependencies:

- [`web`](https://github.com/carpentry-org/web) — HTTP + WebSocket server with non-blocking event loop
- [`llm`](https://github.com/carpentry-org/llm) — multi-provider LLM client (Anthropic, OpenAI, Ollama, Gemini, vLLM)
- [`orm`](https://github.com/carpentry-org/orm) with [`sqlite3`](https://github.com/carpentry-org/sqlite3) — single-table CRUD persistence
- [`simplelog`](https://github.com/carpentry-org/simplelog) — request and event logging

Pulled in transitively: `http-client`, `http`, `socket`, `tls`, `uri`, `json`, `utf8`, `file`, `bufio`, `strbuf`, `time`, `log`.

## Frontend development

For hot reload during frontend work:

```
cd frontend
npm run dev
```

Vite proxies `/api` and `/ws` to the Carp backend on port 3000.

<hr/>

Have fun!
