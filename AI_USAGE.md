# AI-assisted development notes

## How AI was used

AI assistants were used as a development partner for architecture discussion, implementation planning, code review, debugging and documentation. The work was iterative: propose a narrow change, inspect the relevant source, run TypeScript/build/tests, then compare assumptions against runtime behavior and logs.

No `CLAUDE.md`, Cursor rules file or formal prompt configuration was checked into this repository during development. The actual working prompts were conversational and task-specific, not a single reusable system prompt. The examples below summarize the style of instructions used; they are representative, not claimed verbatim transcripts.

## Representative prompt patterns

- "Trace the complete PDF upload-to-indexing path. Identify where ownership, storage integrity, version creation and queue insertion are enforced. Do not change established behavior without tracing its callers."
- "Review the retrieval and answer path. Ensure answers are grounded in retrieved document passages, preserve page/version citations, and abstain when the evidence does not support the question."
- "Diagnose this production failure from the supplied Vercel runtime log. Identify the exact failing module or operation before proposing a code change. Do not infer success from an HTTP 200 alone."
- "After each change, run the build, type checks and automated tests. Distinguish what is verified locally from what still needs a production smoke test."

## One case where AI was wrong

During production debugging, the initial AI diagnosis focused on whether the external scheduler was invoking the ingestion endpoint and whether the production worker was configured. That was a plausible hypothesis because documents remained in the queued state.

The user then supplied the cron execution history and Vercel runtime logs. Those logs showed that the endpoint was reached, the worker claimed the job, and PDF ingestion failed with:

```text
Setting up fake worker failed:
Cannot find module '.../pdfjs-dist/legacy/build/pdf.worker.mjs'
```

The earlier scheduler-focused diagnosis was incomplete: the scheduler and queue claim were working. The actual observed failure was PDF.js worker module resolution in the deployed Vercel function. This was caught by inspecting the runtime stack trace rather than accepting the initial hypothesis. A Vercel `functions.includeFiles` configuration change was then committed to include the PDF.js worker file.

This fix is not described as fully verified until a fresh production deployment successfully extracts and indexes a test PDF to the Ready state.

## Verification discipline

AI-generated changes were not treated as proof of correctness. The checks used were:

- TypeScript compilation and repository build.
- Automated tests for retrieval, chunking, summary and abstention behavior.
- Git history review to confirm changes were committed to `main`.
- Production scheduler execution history and Vercel runtime logs.
- A required end-to-end smoke test: upload a representative PDF, observe ingestion, verify Ready status, ask a question, and inspect its page citation.

## Known limitation

The committed source does not preserve every conversational prompt or model response from the development process. This file documents the workflow and a concrete corrected mistake without presenting reconstructed prompts as exact historical records.
