# ViralLens — Evidence-grounded conversational document intelligence

ViralLens extracts searchable text from private PDFs, retrieves matching passages using PostgreSQL full-text search, and uses one centrally managed platform AI provider to produce natural, conversational answers grounded in those passages. Evidence-only mode remains available as a fallback. No embeddings APIs or vector databases are required.

## Current capabilities

- Supabase email/password authentication and owner-scoped Row Level Security.
- Private PDF storage with server-side PDF signature validation and owner-scoped Storage policies.
- Page-aware PDF text extraction and chunking. Text coordinates preserve line breaks and likely table columns where the PDF text layer exposes them.
- Local Tesseract OCR fallback for image-only pages in mixed or scanned PDFs. Language, page cap and render scale are configurable.
- Durable asynchronous ingestion with leased jobs, retry/backoff, and atomic active-version switching. Upload requests return quickly while a separate worker extracts and indexes the PDF.
- PostgreSQL full-text search ranks passages from the active, ready document version only.
- Centrally managed platform AI through OpenAI, Google Gemini, Anthropic Claude and Groq. The platform owner configures one provider; every user receives AI answers without supplying a personal API key.
- Provider API keys are encrypted at rest using AES-256-GCM with a server-only encryption key; plaintext keys are never returned to the frontend.
- Evidence retrieval remains deterministic and source-grounded. AI answers receive retrieved passages, cite source markers, and fall back to evidence-only answers if the provider fails.
- The answer engine abstains when retrieved evidence does not sufficiently match the question.
- Authenticated version history, pending-processing status, automatic workspace refresh and owner-triggered retry for permanently failed ingestion.

## Operating requirements and limitations

- Production is designed to run on one Vercel project: the Next.js application and existing Express API are deployed together as Vercel Functions. Supabase remains the authentication, private object storage, PostgreSQL and durable queue provider.
- PDF bytes are uploaded directly from the authenticated browser to the private Supabase `documents` bucket. The API verifies the stored PDF signature and SHA-256 before creating the document/version records and enqueueing ingestion. This avoids routing large PDF bodies through Vercel Functions.
- The scheduled ingestion endpoint is `GET /api/cron/ingest`. It processes at most one queued job per invocation and requires the server-only `CRON_SECRET` environment variable. Configure a Vercel schedule that matches the project's plan and expected processing volume. Hobby Cron Jobs are limited to daily execution; Pro supports per-minute schedules. Do not rely on daily execution for interactive document ingestion.
- Vercel Functions have a finite maximum duration. OCR uses Tesseract.js and may need to download language data on first use; large scanned PDFs can exceed a function's execution window. Validate representative PDFs in the deployed environment before production use. OCR remains capped by `OCR_MAX_PAGES` to control memory and latency.
- For local development, run `npm run dev` as before. The local worker continues to poll the durable queue; importing the worker from a serverless function no longer starts its infinite polling loop.
- Keep `SUPABASE_SERVICE_ROLE_KEY`, `AI_CREDENTIALS_ENCRYPTION_KEY`, `PLATFORM_OWNER_EMAIL` and `CRON_SECRET` server-side. Never expose them through `NEXT_PUBLIC_*` variables.
- Table preservation is best-effort based on text positions exposed by the PDF text layer. Complex merged cells, charts, handwriting and unusual multi-column layouts need additional extraction and validation.
- Only the configured platform owner can manage the shared provider in **Platform AI Settings**. The provider key is encrypted and stored server-side; the API service retrieves it for model discovery and chat. The owner does not need to keep a browser session open for other users to use AI. The deployed API service, Supabase database, encryption key and configured provider account must remain available. All end users use the shared provider without entering API keys. The API currently applies in-memory IP-based rate limits to upload and chat routes. Use a shared Redis-backed store for multi-instance deployments. Malware scanning, formal audit events, operational alerting and load testing remain required before a broad public launch.
- Existing Supabase installations must apply migrations `202612100001_evidence_first_search.sql`, `202612100002_ai_usage_metering.sql` (a no-op retained for migration-history continuity), `202612100003_durable_document_ingestion.sql`, `202612100004_atomic_version_reservation.sql`, `202612100005_enforce_document_version_relationships.sql`, `202612100006_retry_failed_ingestion.sql` and `202612100007_remove_ai_usage_metering.sql` in order. The final migration removes any legacy usage table left by earlier builds. Editing SQL files does not update a hosted database automatically.

## Stack

- `apps/web`: Next.js App Router, React and Tailwind.
- `apps/api`: Express, TypeScript, PDF extraction, OCR and API routes.
- `apps/api/src/worker.ts`: durable background ingestion worker.
- `packages/shared`: shared Zod contracts.
- Supabase Auth, private Storage, PostgreSQL, RLS and queue RPCs.

## Setup

1. Create a Supabase project and enable email/password authentication.
2. For a fresh project, run `database/schema.sql` in the Supabase SQL editor. It creates the tables, RPCs, private `documents` bucket and owner-scoped policies.
3. Copy `.env.example` to `.env`. Configure Supabase URL, anon key and server-only service-role key.
4. Run `npm install`.
5. Start the web app and API with `npm run dev`.
6. `npm run dev` starts the web app, API and ingestion worker together.
7. OCR is enabled by default. Set `OCR_ENABLED=false` to disable it; configure `OCR_LANGUAGE`, `OCR_MAX_PAGES` and `OCR_RENDER_SCALE` as needed.


Web: http://localhost:3000  
API: http://localhost:4000  
Health: http://localhost:4000/health

## Validation

```bash
npm run build
npm run typecheck
npm test
```

The API uses the signed-in user's access token and RLS. The worker alone uses the server-only service-role key. Never add it to browser or client configuration.
