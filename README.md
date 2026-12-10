# ViralLens — Evidence-first document intelligence

ViralLens helps people find and verify information in private documents. Core search and evidence extraction do not require a generative LLM, embeddings API or vector database.

## Current capabilities

- Supabase email/password authentication and owner-scoped Row Level Security.
- Private PDF storage with server-side PDF signature validation and owner-scoped Storage policies.
- Page-aware PDF text extraction and chunking. Text coordinates preserve line breaks and likely table columns where the PDF text layer exposes them.
- Local Tesseract OCR fallback for image-only pages in mixed or scanned PDFs. Language, page cap and render scale are configurable.
- Durable asynchronous ingestion with leased jobs, retry/backoff, and atomic active-version switching. Upload requests return quickly while a separate worker extracts and indexes the PDF.
- PostgreSQL full-text search ranks passages from the active, ready document version only.
- Evidence-only answers quote matching source sentences and include document, page, version and passage citations.
- Optional provider-independent AI synthesis through OpenAI, Anthropic, Gemini or an OpenAI-compatible endpoint. Platform-owned credentials stay server-side; end users do not need provider keys.
- Owner-scoped AI token usage metering when synthesis is enabled.
- The answer engine abstains when retrieved evidence does not sufficiently match the question.
- Authenticated version history, pending-processing status, automatic workspace refresh and owner-triggered retry for permanently failed ingestion.

## Operating requirements and limitations

- Run the API and ingestion worker as separate processes. The worker needs `SUPABASE_SERVICE_ROLE_KEY`; keep it server-side and never expose it to the browser.
- For local development, run `npm run dev` in one terminal and `npm run worker:dev --workspace @virallens/api` in another. The worker will poll the durable queue.
- For production, deploy the Next.js web app to Vercel (or another Node host), `Dockerfile.api` as the Express API service, and `Dockerfile.worker` as a long-running worker service. A Vercel serverless function is not a substitute for the continuously running ingestion worker.
- OCR uses Tesseract.js. First use downloads the selected language data; deploy with outbound access or preconfigure the Tesseract cache. OCR is capped by `OCR_MAX_PAGES` to control memory and latency.
- Table preservation is best-effort based on text positions exposed by the PDF text layer. Complex merged cells, charts, handwriting and unusual multi-column layouts need additional extraction and validation.
- AI synthesis is opt-in and only receives retrieved source passages. It must cite source markers, but model output still requires human verification.
- The API currently applies in-memory IP-based rate limits to upload and chat routes. Use a shared Redis-backed store for multi-instance deployments. Malware scanning, formal audit events, operational alerting and load testing remain required before a broad public launch.
- Existing Supabase installations must apply migrations `202612100001_evidence_first_search.sql`, `202612100002_ai_usage_metering.sql`, `202612100003_durable_document_ingestion.sql`, `202612100004_atomic_version_reservation.sql`, `202612100005_enforce_document_version_relationships.sql` and `202612100006_retry_failed_ingestion.sql` in order. Editing SQL files does not update a hosted database automatically.

## Stack

- `apps/web`: Next.js App Router, React and Tailwind.
- `apps/api`: Express, TypeScript, PDF extraction, OCR, provider gateway and API routes.
- `apps/api/src/worker.ts`: durable background ingestion worker.
- `packages/shared`: shared Zod contracts.
- Supabase Auth, private Storage, PostgreSQL, RLS and queue RPCs.

## Setup

1. Create a Supabase project and enable email/password authentication.
2. For a fresh project, run `database/schema.sql` in the Supabase SQL editor. It creates the tables, RPCs, private `documents` bucket and owner-scoped policies.
3. Copy `.env.example` to `.env`. Configure Supabase URL, anon key and server-only service-role key.
4. Run `npm install`.
5. Start the web app and API with `npm run dev`.
6. In another terminal, start the worker with `npm run worker:dev --workspace @virallens/api`.
7. OCR is enabled by default. Set `OCR_ENABLED=false` to disable it; configure `OCR_LANGUAGE`, `OCR_MAX_PAGES` and `OCR_RENDER_SCALE` as needed.
8. Optional AI synthesis: set `AI_SYNTHESIS_ENABLED=true`, choose `AI_CHAT_PROVIDER` (`openai`, `anthropic`, `gemini` or `openai-compatible`), and configure the platform-owned `AI_CHAT_API_KEY` and model. End users never need provider keys.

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
