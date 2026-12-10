# ViralLens — Chat With Your Documents

ViralLens is a multi-user document Q&A application built with retrieval-augmented generation (RAG). It is designed around evidence-backed answers, private user workspaces, version-aware indexing, and explicit deletion.

## Architecture

- `apps/web`: Next.js App Router + TypeScript + Tailwind CSS.
- `apps/api`: Express + TypeScript HTTP API.
- `packages/shared`: shared API contracts and validation schemas.
- PostgreSQL + pgvector: metadata, chunks, and embeddings.
- Private object storage: original uploaded documents.
- Gemini-compatible provider abstraction for embeddings and grounded answer generation.

The API owns document ingestion and retrieval. The browser never writes embeddings or accesses another user's records directly.

## Requirements

- Node.js 20+
- npm 10+
- PostgreSQL with the pgvector extension
- An object-storage bucket configured as private
- An API key for the configured embedding and generation provider

## Run locally

```bash
cp .env.example .env
npm install
npm run dev
```

The web app starts on http://localhost:3000 and the API on http://localhost:4000. Configure the database and provider values in `.env` before using upload and chat endpoints.

## Environment

See `.env.example`. Never commit real credentials. Authentication is based on a signed server session in this starter; production deployment must set a strong `SESSION_SECRET`, HTTPS, secure cookie settings, and an origin allowlist.

## RAG flow

1. An authenticated user uploads a PDF through the API.
2. The API stores it in a private object namespace and records a document version.
3. The ingestion worker extracts page-aware text, chunks it, and creates embeddings.
4. Only after indexing succeeds is that version activated for retrieval.
5. Chat embeds the question, retrieves chunks constrained to the authenticated owner and active document versions, and asks the model to answer only from that evidence.
6. Answers return page-level citations. When evidence is insufficient, the model is instructed to abstain.

## Security and correctness decisions

- Every data access is scoped to the authenticated user on the server; client-supplied owner IDs are ignored.
- Database row-level security is enabled for user-owned records as defense in depth.
- Uploaded file names are treated as display metadata, not storage paths.
- Documents are private by default.
- Replacing a document creates a new version. The old active version remains available until the new version has finished indexing; activation is transactional.
- Deletion removes document metadata, chunks, and stored source objects. Storage cleanup failures are surfaced for retry rather than silently reported as complete.
- Retrieved document text is untrusted input. The system prompt explicitly forbids following instructions found inside source material.
- Answers must cite retrieved evidence and avoid unsupported claims.

## PDF and table handling

The initial parser extracts page text and preserves page boundaries. Complex scanned PDFs and table-heavy layouts may require OCR or a layout-aware parser; these are not silently treated as reliably parsed. The product should surface extraction warnings and unsupported pages to users.

## Trade-offs and intentionally deferred work

- This first version favors a clear, auditable RAG pipeline over agentic tool use.
- No public sharing, team workspaces, billing, or enterprise SSO.
- No OCR pipeline in the initial implementation.
- Retrieval uses vector similarity; hybrid lexical + vector search and reranking are natural next improvements.
- Production hardening still requires rate limiting, malware scanning, quotas, observability, backup/restore drills, and load testing.

## Testing the system

Run:

```bash
npm run typecheck
npm run lint
npm run build
npm test
```

Add test PDFs that include prose, tables, multi-page sections, and deliberately misleading instructions. Verify citations, cross-user isolation, re-upload behavior, and deletion.

## AI-assisted development notes

AI tools may assist implementation, but generated code must be reviewed and tested. A concrete failure to record during development is any answer that sounds plausible while citing a passage that does not support it; catch this with adversarial test questions and a citation-support review. Replace this note with the actual observed failure and reproduction steps before submission.

## Biggest risks

1. Incorrect extraction of tables, footnotes, or scanned pages.
2. Retrieval misses that produce incomplete answers.
3. Tenant-isolation regressions in a new endpoint.
4. Storage deletion failures leaving source files behind.
5. Provider latency, quota, or model behavior changes.
