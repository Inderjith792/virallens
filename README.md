# ViralLens

**Evidence-grounded conversational document intelligence**

ViralLens turns private PDFs into searchable, versioned sources that people can question in natural language. Answers are grounded in retrieved passages, with document, version and page citations. When the evidence is weak, the system abstains instead of inventing an answer.

- **Live application:** https://virallens-delta.vercel.app
- **Source and commit history:** https://github.com/Inderjith792/virallens
- **Architecture:** Next.js + Express + Supabase + PostgreSQL full-text search
- **Local start:** `npm run dev`

> **Submission verification note:** The production URL is available, but the latest PDF.js packaging fix must be deployed and a fresh upload-to-Ready flow verified before claiming production ingestion is fully validated. The latest fix is in the `main` branch history.

## What it does

- Email/password authentication with Supabase Auth and owner-scoped Row Level Security.
- Private PDF storage with server-side PDF signature and SHA-256 integrity validation.
- Direct browser-to-Supabase uploads so large PDFs do not pass through Vercel request-body limits.
- Page-aware PDF text extraction and chunking. Text coordinates are used to preserve reading order and likely table columns where the PDF text layer exposes them.
- Tesseract.js OCR fallback for image-only pages in mixed or scanned PDFs.
- Durable asynchronous ingestion with leased queue jobs, retries/backoff and atomic active-version switching.
- PostgreSQL full-text search over the active, ready version only.
- Centrally managed platform AI through OpenAI, Gemini, Claude and Groq. The platform owner configures the shared provider; end users do not need their own API keys.
- AES-256-GCM encryption for the centrally stored provider credential.
- Evidence-first answers with source citations, deterministic extractive fallback and abstention when evidence is insufficient.
- Document version history, processing status and retry for failed ingestion.

## Run it locally

### Requirements

- Node.js 20 or newer (the project was developed and validated with Node 24).
- npm.
- A Supabase project with email/password authentication enabled.

### Setup

1. Clone the repository and install dependencies:

   ```bash
   git clone https://github.com/Inderjith792/virallens.git
   cd virallens
   npm install
   ```

2. Create a Supabase project. Run `database/schema.sql` in the Supabase SQL editor for a fresh database. For an existing database, apply the numbered migrations in `supabase/migrations` in order.

3. Copy `.env.example` to `.env` and configure the Supabase URL, anon key and server-only service-role key. Configure `AI_CREDENTIALS_ENCRYPTION_KEY` with a stable base64-encoded 32-byte key and set `PLATFORM_OWNER_EMAIL` to the account that will manage the shared AI provider.

4. Start the complete local stack:

   ```bash
   npm run dev
   ```

   This starts the shared package build, Next.js web app, Express API and continuously polling ingestion worker.

5. Open:
   - Web: http://localhost:3000
   - API health: http://localhost:4000/health

The local worker polls the durable Supabase queue every 1.5 seconds by default. OCR is enabled by default. Set `OCR_ENABLED=false` to disable it; tune `OCR_LANGUAGE`, `OCR_MAX_PAGES` and `OCR_RENDER_SCALE` as needed.

### Environment variables

See `.env.example` for the complete list. The most important values are:

| Variable | Purpose |
|---|---|
| `SUPABASE_URL` | Supabase project URL |
| `SUPABASE_ANON_KEY` | Server-side API access using the signed-in user's token |
| `SUPABASE_SERVICE_ROLE_KEY` | Worker/admin access; server only |
| `NEXT_PUBLIC_SUPABASE_URL` | Browser Supabase URL |
| `NEXT_PUBLIC_SUPABASE_ANON_KEY` | Browser-safe Supabase anon key |
| `AI_CREDENTIALS_ENCRYPTION_KEY` | Stable key used to encrypt the shared provider credential |
| `PLATFORM_OWNER_EMAIL` | Account permitted to configure platform AI |
| `CRON_SECRET` | Authorizes production ingestion invocations |
| `OCR_ENABLED`, `OCR_LANGUAGE`, `OCR_MAX_PAGES` | OCR behavior |

Never put service-role keys, provider API keys, the encryption key or `CRON_SECRET` in a `NEXT_PUBLIC_*` variable or commit real secrets.

## How it works

1. **Authenticate and upload.** The browser signs in through Supabase Auth, requests an upload intent from the API, and uploads the PDF directly to private Supabase Storage.
2. **Verify and enqueue.** The API verifies ownership, object existence, PDF signature, size and SHA-256. It creates the document/version records and a durable ingestion job.
3. **Extract and index.** A worker claims a leased job, downloads the private object, extracts page text, applies OCR to pages without readable text when enabled, chunks the text and writes page-aware chunks to PostgreSQL.
4. **Publish a version.** The completion RPC marks ingestion successful and atomically switches the document's active version. Search only sees the active, ready version.
5. **Answer with evidence.** PostgreSQL full-text search retrieves relevant passages. The answer engine either returns source-grounded excerpts, calls the configured platform AI with those passages, or abstains when evidence is insufficient. Provider failure falls back to evidence-only output.

### Local versus production workers

Locally, `npm run dev` starts a continuously polling worker. In production, the worker is invoked through `GET /api/cron/ingest` and processes at most one job per invocation. The endpoint requires `Authorization: Bearer <CRON_SECRET>`. Configure an external scheduler (for example, cron-job.org) at a cadence supported by the hosting plan. A successful HTTP response with `processed: true` means a job was claimed and attempted; it does not by itself prove indexing succeeded. Check the document/version status and runtime logs.

Production also requires the Supabase schema/migrations, private `documents` storage bucket, all environment variables, and a working scheduler. The Vercel project is configured from the repository root because API function handlers live in the root `api/` directory.

## Architecture and key decisions

- **PostgreSQL full-text search instead of vector search:** avoids embedding cost and a separate vector service, keeps retrieval explainable and makes source passage provenance straightforward. The trade-off is weaker semantic recall for paraphrases and conceptually related wording.
- **Evidence-first answers:** retrieval happens before AI generation; the model receives passages rather than the whole PDF. This reduces unsupported claims and keeps citations tied to source chunks. It can produce less fluent or less complete answers when retrieval misses relevant evidence.
- **Asynchronous durable ingestion:** uploads return quickly and queue jobs survive function restarts. The trade-off is operational complexity: workers, leases, retries and scheduling must all be healthy.
- **Direct-to-Storage upload:** avoids serverless request-body limits and reduces API memory pressure. It requires a two-step upload/finalization flow and careful ownership/integrity checks.
- **Shared platform AI configuration:** gives a simple end-user experience and centralized cost/provider control. The trade-off is shared provider capacity and centralized credential risk.
- **Versioned documents with atomic activation:** users can upload a new version without exposing partially indexed content. Search remains on the last ready version until the new version completes.

## What I chose not to build (yet)

- **Vector embeddings / hybrid retrieval:** deferred to keep the system simpler and cost predictable while validating whether PostgreSQL lexical retrieval is sufficient.
- **Collaborative workspaces, teams and document sharing:** current access model is owner-scoped; sharing introduces a larger permissions and audit surface.
- **Streaming AI responses and multi-agent workflows:** not required to validate the core evidence-grounded question-answering loop.
- **Complex table reconstruction, charts, handwriting and image understanding:** PDF text coordinates and OCR cover a useful baseline, but not full document layout understanding.
- **Enterprise SSO, billing, usage plans and customer-managed provider keys:** deferred until core reliability, tenancy and usage patterns are proven.
- **Malware scanning and broad compliance/audit tooling:** identified as launch requirements, not represented as implemented capabilities.

## Biggest product and engineering risks

1. **Ingestion reliability in serverless production.** PDF.js worker packaging, OCR runtime, function duration and external scheduler cadence can cause delayed or failed indexing. A local success is not proof of production success.
2. **Retrieval quality.** PostgreSQL lexical search can miss semantically relevant passages, especially for paraphrased questions, scanned layouts or complex tables.
3. **OCR accuracy and cost.** Scanned PDFs can be slow, language-dependent and error-prone; OCR page caps can leave some documents incomplete.
4. **AI hallucination and citation quality.** Evidence grounding reduces risk but does not guarantee that a generated answer faithfully interprets every passage. Users should inspect cited source pages for consequential decisions.
5. **Security and privacy.** Private storage, RLS and server-only secrets are foundational, but production still needs independent security review, malware scanning, formal audit events and retention/deletion policies.
6. **Operational scaling.** The current in-memory rate limiter is not shared across serverless instances. Multi-instance use needs a shared rate-limit store, monitoring, alerts and load testing.
7. **Shared-provider availability and spend.** A single platform credential simplifies onboarding but creates a shared quota, availability and cost dependency.

## AI setup and development notes

This repository does not currently contain a `CLAUDE.md`, Cursor rules file or a checked-in prompt library. AI assistance was used as a coding/review partner through iterative task prompts and inspection of compiler output, tests, runtime logs and actual application behavior. See [AI_USAGE.md](./AI_USAGE.md) for the workflow, representative prompt patterns and a documented instance where an AI diagnosis was wrong and corrected using production evidence.

## Validation

Run:

```bash
npm run build
npm run lint
npm test
```

The recorded pre-deployment validation passed: build, TypeScript checks and 7 automated tests. These tests cover query parsing, page-aware chunking, globally unique chunk indices, summary intent, extractive summaries, evidence abstention and source-coordinate preservation. They do not replace a live end-to-end test with real PDFs, OCR and the production scheduler.

## Repository

The repository contains the complete source and commit history on `main`: https://github.com/Inderjith792/virallens

The project is a working prototype, not a claim of production-hardened enterprise document processing. The remaining risks above are intentionally disclosed.
