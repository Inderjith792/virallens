# ViralLens — Evidence-first document intelligence

ViralLens helps people find and verify information in private documents. Core search and answer extraction do **not** require a generative LLM, embeddings API, or vector database.

## Current capabilities

- Supabase email/password authentication and owner-scoped Row Level Security.
- Private PDF storage with server-side PDF signature validation.
- Page-aware PDF text extraction and chunking. Text coordinates preserve line breaks and likely table columns when present in the PDF text layer.
- PostgreSQL full-text search ranks passages from the active, ready document version only.
- Answers quote matching source sentences and include document, page, version and passage citations.\n- Optional provider-independent synthesis via OpenAI, Anthropic, Gemini or an OpenAI-compatible endpoint; platform-owned credentials stay server-side. Evidence-only mode remains the default.\n- Owner-scoped AI token usage metering when synthesis is enabled.
- The answer engine abstains when retrieved evidence does not sufficiently match the question; it does not generate unsupported facts.
- Document replacement creates a new version and activates it only after its content is indexed.
- Document deletion removes stored PDF objects and cascades database rows for versions and passages.

## Limitations — no claims beyond implementation

- Scanned/image-only PDFs are rejected with an explicit message. OCR is not implemented yet.
- Table preservation is best-effort based on text positions exposed by the PDF text layer. Complex merged cells, charts, handwriting and multi-column layouts need additional extraction and validation.
- Evidence-only mode returns source excerpts. Optional AI synthesis is opt-in and only sees retrieved source passages; it must cite source markers. It is not a guarantee of perfect interpretation, so verify citations.
- Ingestion runs synchronously in the API request. A durable worker queue, deletion retry/reconciliation, malware scanning, audit events, rate limits and operational monitoring are still needed before a public production launch.
- Existing Supabase installations must apply `database/migrations/202612100001_evidence_first_search.sql` and `database/migrations/202612100002_ai_usage_metering.sql` before deploying this version. Editing a SQL file does not update a hosted database automatically.

## Stack

- `apps/web`: Next.js App Router, React and Tailwind.
- `apps/api`: Express, TypeScript, PDF text extraction and lexical evidence retrieval.
- `packages/shared`: shared Zod contracts.
- Supabase Auth, private Storage, PostgreSQL and RLS. No model provider is required for core document Q&A.

## Setup

1. Create a Supabase project and enable email/password authentication.
2. Run `database/schema.sql` in the Supabase SQL editor for a fresh project. It creates the private `documents` bucket and owner-scoped Storage policies.
4. Copy `.env.example` to `.env` and configure the Supabase values.
5. Run `npm install`, then `npm run dev`.\n6. Optional AI synthesis: set `AI_SYNTHESIS_ENABLED=true`, choose `AI_CHAT_PROVIDER` (`openai`, `anthropic`, `gemini` or `openai-compatible`) and add the platform-owned `AI_CHAT_API_KEY` and model. End users never need provider keys.\n7. OCR is enabled by default; set `OCR_ENABLED=false` to disable it.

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
