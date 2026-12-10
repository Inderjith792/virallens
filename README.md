# ViralLens — Evidence-first document intelligence

ViralLens helps people find and verify information in private documents. Core search and evidence extraction do not require a generative LLM, embeddings API or vector database.

## Current capabilities

- Supabase email/password authentication and owner-scoped Row Level Security.
- Private PDF storage with server-side PDF signature validation and owner-scoped Storage policies.
- Page-aware PDF text extraction and chunking. Text coordinates preserve line breaks and likely table columns where the PDF text layer exposes them.
- Local Tesseract OCR fallback for image-only pages in mixed or scanned PDFs. Language, page cap and render scale are configurable.
- PostgreSQL full-text search ranks passages from the active, ready document version only.
- Evidence-only answers quote matching source sentences and include document, page, version and passage citations.
- Optional provider-independent AI synthesis through OpenAI, Anthropic, Gemini or an OpenAI-compatible endpoint. Platform-owned credentials stay server-side; end users do not need provider keys.
- Owner-scoped AI token usage metering when synthesis is enabled.
- The answer engine abstains when retrieved evidence does not sufficiently match the question.
- Document replacement creates a new version and activates it only after its content is indexed. Authenticated version history is available in the workspace.

## Limitations and operating requirements

- OCR uses Tesseract.js. First use downloads the selected language data; deploy with outbound access or preconfigure the Tesseract cache.
- OCR is capped by `OCR_MAX_PAGES` to control memory and latency. Very large scans should be split or processed by a dedicated worker.
- Table preservation is best-effort based on text positions exposed by the PDF text layer. Complex merged cells, charts, handwriting and multi-column layouts need additional extraction and validation.
- AI synthesis is opt-in and only receives retrieved source passages. It must cite source markers, but model output still requires human verification.
- Ingestion currently runs synchronously in the API request. A durable worker queue, deletion reconciliation, malware scanning, audit events, rate limits and operational monitoring remain required before public production launch.
- Existing Supabase installations must apply `database/migrations/202612100001_evidence_first_search.sql` and `database/migrations/202612100002_ai_usage_metering.sql` before deploying this version. Editing SQL files does not update a hosted database automatically.

## Stack

- `apps/web`: Next.js App Router, React and Tailwind.
- `apps/api`: Express, TypeScript, PDF extraction, OCR and lexical evidence retrieval.
- `packages/shared`: shared Zod contracts.
- Supabase Auth, private Storage, PostgreSQL and RLS. No model provider is required for core document Q&A.

## Setup

1. Create a Supabase project and enable email/password authentication.
2. Run `database/schema.sql` in the Supabase SQL editor for a fresh project. It creates the private `documents` bucket and owner-scoped Storage policies.
3. Copy `.env.example` to `.env` and configure Supabase.
4. Run `npm install`, then `npm run dev`.
5. OCR is enabled by default. Set `OCR_ENABLED=false` to disable it; set `OCR_LANGUAGE`, `OCR_MAX_PAGES` and `OCR_RENDER_SCALE` to tune it.
6. Optional AI synthesis: set `AI_SYNTHESIS_ENABLED=true`, choose `AI_CHAT_PROVIDER` (`openai`, `anthropic`, `gemini` or `openai-compatible`), and configure the platform-owned `AI_CHAT_API_KEY` and model. The OpenAI-compatible option can target a self-hosted inference gateway.

Web: http://localhost:3000  
API: http://localhost:4000  
Health: http://localhost:4000/health

## Validation

```bash
npm run build
npm run typecheck
npm test
```

The API uses the signed-in user's access token and RLS. Never add a Supabase service-role key to browser or client configuration.
