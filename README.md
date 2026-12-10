# ViralLens — Chat With Your Documents

A full-stack PDF Q&A application built with Next.js, Express, TypeScript, Supabase Auth/Storage/Postgres + pgvector, and Gemini.

## Implemented

- Email/password sign-up and sign-in.
- Private per-user PDF storage and database row-level security.
- PDF text extraction, page-aware chunking, SHA-256 fingerprints and Gemini embeddings.
- Semantic retrieval restricted to the authenticated user and active, ready document versions.
- Evidence-grounded answers with inline source references and page-level excerpts.
- Replace a document with a new version; the active version switches only after indexing succeeds.
- Delete a document, its indexed chunks/versions and stored PDF objects.

Scanned/image-only PDFs are rejected with an explicit OCR-not-supported error. Table extraction relies on the PDF text layer and is not layout-faithful for complex tables.

## Stack

- `apps/web`: Next.js App Router, React and Tailwind.
- `apps/api`: Express, TypeScript, PDF parsing and Gemini integration.
- `packages/shared`: shared Zod contracts.
- Supabase Auth, private Storage, Postgres, pgvector and RLS.

## Setup

1. Create a Supabase project and enable email/password authentication.
2. Run `database/schema.sql` in the Supabase SQL editor.
3. Create a Gemini API key.
4. Copy `.env.example` to `.env`; set the Supabase URL and anon key, Gemini API key, and browser variables. The API deliberately uses the user's access token and RLS; do not configure a service-role key.
5. Run:

```bash
npm install
npm run dev
```

Web: http://localhost:3000  
API: http://localhost:4000  
Health: http://localhost:4000/health

## RAG and version lifecycle

The API verifies each Supabase access token and derives the owner from the verified identity. PDFs are stored under `<user-id>/<document-id>/vN.pdf` in a private bucket. Extracted page text is chunked and embedded. A version becomes active only after all chunks are stored. Retrieval joins documents and versions and requires matching owner, ready status and active-version equality. The generation prompt treats retrieved text as untrusted and asks the model to abstain when evidence is insufficient.

## Commands

```bash
npm run dev
npm run build
npm run typecheck
npm run lint
npm test
```

## Known limitations and risks

- OCR for scanned PDFs is not implemented.
- Complex tables, charts, footnotes and multi-column layouts may extract poorly.
- Ingestion runs synchronously in the API request; production should use a durable worker queue.
- Hybrid lexical/vector retrieval, reranking, streaming, rate limits, quotas, malware scanning, audit logs and observability remain future hardening.
- Storage deletion and DB deletion are sequential and should be backed by a durable retry/reconciliation job.
- A failed replacement may leave a failed version record; production should expose retry/cleanup controls.

## AI-assisted development

Before submission, record a real model failure found during testing, including the question, unsupported answer, how evidence/citation review caught it, and the fix. Do not present a hypothetical failure as an observed one.
