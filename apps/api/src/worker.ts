import { config as loadEnv } from "dotenv";
loadEnv({ path: process.env.DOTENV_CONFIG_PATH ?? "../../.env.local" });
import { randomUUID } from "node:crypto";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createClient } from "@supabase/supabase-js";
import { chunkPages, extractPdfPages } from "./services/chunk.js";
import { recognizePdfPages } from "./services/ocr.js";

type IngestionJob = {
  job_id: string; document_id: string; version_id: string; owner_id: string;
  storage_key: string; attempt: number;
};

const url = process.env.SUPABASE_URL;
const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
if (!url || !serviceKey) {
  throw new Error("The ingestion worker requires SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY. Keep the service-role key server-side only.");
}
const supabase = createClient(url, serviceKey, { auth: { persistSession: false, autoRefreshToken: false } });
const bucket = process.env.SUPABASE_STORAGE_BUCKET ?? "documents";
const workerId = `virallens-${process.pid}-${randomUUID().slice(0, 8)}`;
const pollMs = Math.max(500, Number(process.env.WORKER_POLL_INTERVAL_MS ?? 1500));
let stopping = false;

async function processJob(job: IngestionJob) {
  const { data: file, error: downloadError } = await supabase.storage.from(bucket).download(job.storage_key);
  if (downloadError || !file) throw downloadError ?? new Error("Could not download source PDF from private storage.");
  const buffer = Buffer.from(await file.arrayBuffer());
  if (!buffer.subarray(0, 1024).toString("latin1").includes("%PDF-")) throw new Error("Stored object failed PDF signature validation.");

  const pages = await extractPdfPages(buffer);
  const needingOcr = pages.filter((page) => !page.text.trim()).map((page) => page.page);
  let extractionWarning: string | null = null;
  if (needingOcr.length && process.env.OCR_ENABLED !== "false") {
    const recognized = await recognizePdfPages(buffer, needingOcr);
    for (const page of pages) page.text = recognized.get(page.page) || page.text;
    const unreadable = pages.filter((page) => !page.text.trim()).map((page) => page.page);
    if (unreadable.length) extractionWarning = `No readable text could be extracted from pages: ${unreadable.join(", ")}.`;
  } else if (needingOcr.length) {
    extractionWarning = `OCR is disabled. Pages requiring OCR: ${needingOcr.join(", ")}.`;
  }

  const readablePages = pages.filter((page) => page.text.trim());
  if (!readablePages.length) throw new Error("No readable text could be extracted. Enable OCR or upload a text-based PDF.");
  const chunks = chunkPages(readablePages);
  if (!chunks.length) throw new Error("PDF extraction completed but produced no searchable passages.");

  const { error: clearError } = await supabase.from("document_chunks").delete().eq("version_id", job.version_id);
  if (clearError) throw clearError;
  const rows = chunks.map((chunk) => ({
    document_id: job.document_id, version_id: job.version_id, owner_id: job.owner_id,
    page_number: chunk.page, chunk_index: chunk.index, content: chunk.content
  }));
  for (let offset = 0; offset < rows.length; offset += 100) {
    const { error } = await supabase.from("document_chunks").insert(rows.slice(offset, offset + 100));
    if (error) throw error;
  }
  const { error: metadataError } = await supabase.from("document_versions")
    .update({ page_count: pages.length, extraction_warning: extractionWarning })
    .eq("id", job.version_id);
  if (metadataError) throw metadataError;

  const { error: completeError } = await supabase.rpc("complete_document_ingestion_job", { target_job_id: job.job_id, target_worker_id: workerId });
  if (completeError) throw completeError;
  console.log(JSON.stringify({ event: "ingestion_completed", jobId: job.job_id, documentId: job.document_id, versionId: job.version_id, pages: readablePages.length, chunks: rows.length }));
}

export async function processNextJob() {
  const { data, error } = await supabase.rpc("claim_document_ingestion_job", { worker_id: workerId, lease_seconds: 3600 });
  if (error) throw error;
  const job = (data?.[0] ?? null) as IngestionJob | null;
  if (!job) return false;
  console.log(JSON.stringify({ event: "ingestion_started", jobId: job.job_id, attempt: job.attempt, workerId }));
  try {
    await processJob(job);
  } catch (error) {
    // Supabase, PDF.js, and browser-compatible libraries may throw plain objects
    // rather than Error instances. Preserve their structured details instead of
    // replacing the actual failure with the unhelpful "Unknown ingestion failure".
    const errorDetails = error instanceof Error
      ? { name: error.name, message: error.message, stack: error.stack }
      : error && typeof error === "object"
        ? error as Record<string, unknown>
        : { thrownValue: String(error) };
    const message = typeof errorDetails.message === "string"
      ? errorDetails.message
      : JSON.stringify(errorDetails);
    console.error(JSON.stringify({
      event: "ingestion_failed",
      jobId: job.job_id,
      documentId: job.document_id,
      versionId: job.version_id,
      attempt: job.attempt,
      error: errorDetails
    }));
    const { error: failError } = await supabase.rpc("fail_document_ingestion_job", {
      target_job_id: job.job_id,
      target_worker_id: workerId,
      error_message: message.slice(0, 2000)
    });
    if (failError) {
      console.error(JSON.stringify({
        event: "ingestion_failure_recording_failed",
        jobId: job.job_id,
        code: failError.code,
        message: failError.message,
        details: failError.details,
        hint: failError.hint
      }));
      throw failError;
    }
  }
  return true;
}

async function run() {
  console.log(JSON.stringify({ event: "worker_started", workerId, pollMs }));
  while (!stopping) {
    try {
      const found = await processNextJob();
      if (!found) await new Promise((resolve) => setTimeout(resolve, pollMs));
    } catch (error) {
      console.error("Ingestion worker poll failed:", error);
      await new Promise((resolve) => setTimeout(resolve, Math.max(pollMs, 5000)));
    }
  }
  console.log(JSON.stringify({ event: "worker_stopped", workerId }));
}

// Importing this module from a Vercel Function must never start the
// long-running local polling loop. The cron handler calls processNextJob()
// exactly once per invocation.
const invokedFile = process.argv[1] ? resolve(process.argv[1]) : "";
const isDirectExecution = invokedFile !== "" && fileURLToPath(import.meta.url) === invokedFile;

if (isDirectExecution) {
  process.on("SIGINT", () => { stopping = true; });
  process.on("SIGTERM", () => { stopping = true; });
  void run();
}
