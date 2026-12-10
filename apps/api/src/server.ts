import express, { type Request, type Response, type NextFunction } from "express";
import cors from "cors";
import helmet from "helmet";
import morgan from "morgan";
import multer from "multer";
import rateLimit from "express-rate-limit";
import { createHash, randomUUID } from "node:crypto";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { chatRequestSchema } from "@virallens/shared";
import { buildEvidenceAnswer, buildSearchExpression } from "./services/chunk.js";
import { synthesizeEvidence } from "./services/ai-provider.js";

type UserRequest = Request & { supabase?: SupabaseClient; userId?: string };
const bucket = process.env.SUPABASE_STORAGE_BUCKET ?? "documents";
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: Number(process.env.MAX_UPLOAD_BYTES ?? 25 * 1024 * 1024), files: 1 },
  fileFilter: (_req, file, callback) => callback(null, file.mimetype === "application/pdf" || file.originalname.toLowerCase().endsWith(".pdf"))
});

function clientFor(token: string) {
  const url = process.env.SUPABASE_URL;
  const key = process.env.SUPABASE_ANON_KEY;
  if (!url || !key) throw new Error("Supabase environment is not configured.");
  return createClient(url, key, { global: { headers: { Authorization: `Bearer ${token}` } }, auth: { persistSession: false, autoRefreshToken: false } });
}

async function auth(req: UserRequest, res: Response, next: NextFunction) {
  try {
    const token = req.headers.authorization?.replace(/^Bearer\s+/i, "");
    if (!token) return res.status(401).json({ error: { code: "AUTH_REQUIRED", message: "Sign in to continue." } });
    const supabase = clientFor(token);
    const { data, error } = await supabase.auth.getUser(token);
    if (error || !data.user) return res.status(401).json({ error: { code: "INVALID_SESSION", message: "Your session is invalid or expired." } });
    req.supabase = supabase;
    req.userId = data.user.id;
    next();
  } catch (error) { next(error); }
}

const userRateLimit = (windowMs: number, limit: number) => rateLimit({
  windowMs, limit, standardHeaders: true, legacyHeaders: false
});
const uploadLimiter = userRateLimit(15 * 60 * 1000, 12);
const chatLimiter = userRateLimit(60 * 1000, 45);

function validatePdf(file: Express.Multer.File) {
  if (!file.buffer.subarray(0, 1024).toString("latin1").includes("%PDF-")) {
    throw new Error("The uploaded file is not a valid PDF. The file extension and MIME type alone are not trusted.");
  }
}

export function createApp() {
  const app = express();
  app.disable("x-powered-by");
  if (process.env.TRUST_PROXY === "true") app.set("trust proxy", 1);
  app.use(helmet());
  app.use(cors({ origin: (process.env.WEB_URL ?? "http://localhost:3000").split(","), credentials: true }));
  app.use(express.json({ limit: "1mb" }));
  app.use(morgan("tiny"));
  app.get("/health", (_req, res) => res.json({ status: "ok", service: "virallens-api", answerMode: "evidence-extraction", generativeAiRequired: false, ocrEnabled: process.env.OCR_ENABLED !== "false", aiSynthesisAvailable: process.env.AI_SYNTHESIS_ENABLED === "true" && ["openai", "anthropic", "gemini", "openai-compatible"].includes(process.env.AI_CHAT_PROVIDER ?? "") && (process.env.AI_CHAT_PROVIDER === "openai-compatible" || Boolean(process.env.AI_CHAT_API_KEY)) }));

  app.get("/api/documents", auth, async (req: UserRequest, res, next) => {
    try {
      const { data, error } = await req.supabase!.from("documents")
        .select("id,name,mime_type,status,active_version,created_at,updated_at")
        .order("created_at", { ascending: false });
      if (error) throw error;
      const { data: pendingJobs, error: jobsError } = await req.supabase!
        .from("document_ingestion_jobs").select("document_id,version_id,status")
        .in("status", ["queued", "processing"]);
      if (jobsError) throw jobsError;
      const pendingByDocument = new Map((pendingJobs ?? []).map((job: any) => [job.document_id, job]));
      res.json({ documents: (data ?? []).map((document: any) => ({
        ...document,
        pendingVersion: pendingByDocument.has(document.id),
        pendingVersionStatus: (pendingByDocument.get(document.id) as any)?.status ?? null
      })) });
    } catch (error) { next(error); }
  });

  app.post("/api/documents", auth, uploadLimiter, upload.single("file"), async (req: UserRequest, res, next) => {
    let storageKey: string | undefined;
    let documentId: string | undefined;
    try {
      if (!req.file) return res.status(400).json({ error: { code: "PDF_REQUIRED", message: "Choose a PDF file." } });
      validatePdf(req.file);
      const supabase = req.supabase!;
      const owner = req.userId!;
      const { count: documentCount, error: countError } = await supabase.from("documents").select("id", { count: "exact", head: true });
      if (countError) throw countError;
      if ((documentCount ?? 0) >= Number(process.env.MAX_DOCUMENTS_PER_USER ?? 100)) {
        return res.status(429).json({ error: { code: "DOCUMENT_QUOTA", message: "Your workspace has reached its document limit." } });
      }
      const name = req.file.originalname.replace(/[\\/]/g, "_").slice(0, 180);
      documentId = randomUUID();
      const versionId = randomUUID();
      storageKey = `${owner}/${documentId}/v1.pdf`;
      const { error: storeError } = await supabase.storage.from(bucket).upload(storageKey, req.file.buffer, { contentType: "application/pdf", upsert: false });
      if (storeError) throw storeError;
      const { error: docError } = await supabase.from("documents").insert({
        id: documentId, owner_id: owner, name, mime_type: "application/pdf",
        storage_key: storageKey, status: "processing", active_version: null
      });
      if (docError) throw docError;
      const { error: versionError } = await supabase.from("document_versions").insert({
        id: versionId, document_id: documentId, version: 1, storage_key: storageKey,
        sha256: createHash("sha256").update(req.file.buffer).digest("hex"), status: "processing"
      });
      if (versionError) throw versionError;
      const { error: jobError } = await supabase.from("document_ingestion_jobs").insert({
        owner_id: owner, document_id: documentId, version_id: versionId, storage_key: storageKey
      });
      if (jobError) throw jobError;
      res.status(202).json({ document: { id: documentId, name, status: "processing", active_version: null }, status: "queued" });
    } catch (error) {
      if (storageKey && req.supabase) {
        await req.supabase.storage.from(bucket).remove([storageKey]);
        if (documentId) await req.supabase.from("documents").delete().eq("id", documentId);
      }
      next(error);
    }
  });

  app.get("/api/documents/:id/download", auth, async (req: UserRequest, res, next) => {
    try {
      const { data: document, error: documentError } = await req.supabase!
        .from("documents").select("id,active_version").eq("id", req.params.id).single();
      if (documentError || !document) return res.status(404).json({ error: { code: "NOT_FOUND", message: "Document not found." } });
      if (!document.active_version) return res.status(409).json({ error: { code: "NOT_READY", message: "The first document version is still processing." } });
      const { data: version, error: versionError } = await req.supabase!
        .from("document_versions").select("storage_key").eq("document_id", document.id).eq("version", document.active_version).single();
      if (versionError || !version) throw versionError ?? new Error("Active document version not found.");
      const { data: signed, error: signedError } = await req.supabase!.storage.from(bucket).createSignedUrl(version.storage_key, 60);
      if (signedError) throw signedError;
      res.json({ signedUrl: signed.signedUrl, expiresIn: 60 });
    } catch (error) { next(error); }
  });

  app.get("/api/documents/:id/versions", auth, async (req: UserRequest, res, next) => {
    try {
      const { data: document, error: documentError } = await req.supabase!
        .from("documents").select("id").eq("id", req.params.id).single();
      if (documentError || !document) return res.status(404).json({ error: { code: "NOT_FOUND", message: "Document not found." } });
      const { data, error } = await req.supabase!
        .from("document_versions")
        .select("id,version,status,page_count,sha256,extraction_warning,created_at")
        .eq("document_id", req.params.id)
        .order("version", { ascending: false });
      if (error) throw error;
      const { data: jobs, error: jobsError } = await req.supabase!
        .from("document_ingestion_jobs").select("version_id,status,last_error").eq("document_id", req.params.id);
      if (jobsError) throw jobsError;
      const jobByVersion = new Map((jobs ?? []).map((job: any) => [job.version_id, job]));
      res.json({ versions: (data ?? []).map((version: any) => ({
        ...version,
        jobStatus: (jobByVersion.get(version.id) as any)?.status ?? null,
        lastError: (jobByVersion.get(version.id) as any)?.last_error ?? null
      })) });
    } catch (error) { next(error); }
  });

  app.post("/api/documents/:id/versions/:version/retry", auth, async (req: UserRequest, res, next) => {
    try {
      const version = Number(req.params.version);
      if (!Number.isInteger(version) || version < 1) return res.status(400).json({ error: { code: "INVALID_VERSION", message: "A valid document version is required." } });
      const { error } = await req.supabase!.rpc("retry_document_ingestion_job", {
        target_document_id: req.params.id, target_version: version
      });
      if (error) throw error;
      res.status(202).json({ documentId: req.params.id, version, status: "queued" });
    } catch (error) { next(error); }
  });

  app.post("/api/documents/:id/versions", auth, uploadLimiter, upload.single("file"), async (req: UserRequest, res, next) => {
    let storageKey: string | undefined;
    let versionId: string | undefined;
    try {
      if (!req.file) return res.status(400).json({ error: { code: "PDF_REQUIRED", message: "Choose a PDF file." } });
      validatePdf(req.file);
      const supabase = req.supabase!;
      const owner = req.userId!;
      const id = req.params.id;
      const { data: document, error: documentError } = await supabase.from("documents").select("id,status").eq("id", id).single();
      if (documentError || !document) return res.status(404).json({ error: { code: "NOT_FOUND", message: "Document not found." } });
      if (document.status === "deleting") return res.status(409).json({ error: { code: "DOCUMENT_DELETING", message: "This document is being deleted and cannot accept a new version." } });
      storageKey = `${owner}/${id}/${randomUUID()}.pdf`;
      const { error: storeError } = await supabase.storage.from(bucket).upload(storageKey, req.file.buffer, { contentType: "application/pdf", upsert: false });
      if (storeError) throw storeError;
      const { data: reservation, error: reservationError } = await supabase.rpc("reserve_document_version", {
        target_document_id: id,
        target_storage_key: storageKey,
        target_sha256: createHash("sha256").update(req.file.buffer).digest("hex")
      });
      if (reservationError) throw reservationError;
      const allocated = reservation?.[0];
      if (!allocated?.version_id || !allocated?.version_number) throw new Error("Could not reserve a document version.");
      versionId = allocated.version_id;
      const { error: jobError } = await supabase.from("document_ingestion_jobs").insert({
        owner_id: owner, document_id: id, version_id: versionId, storage_key: storageKey
      });
      if (jobError) throw jobError;
      res.status(202).json({ documentId: id, version: allocated.version_number, status: "queued" });
    } catch (error) {
      if (versionId && req.supabase) await req.supabase.from("document_versions").delete().eq("id", versionId);
      if (storageKey && req.supabase) await req.supabase.storage.from(bucket).remove([storageKey]);
      next(error);
    }
  });

  app.post("/api/chat", auth, chatLimiter, async (req: UserRequest, res, next) => {
    try {
      const parsed = chatRequestSchema.safeParse(req.body);
      if (!parsed.success) return res.status(400).json({ error: { code: "INVALID_REQUEST", message: "Provide a valid question and document selection." } });
      if (parsed.data.documentIds && parsed.data.documentIds.length === 0) {
        return res.json({ answer: "Select at least one document before asking a question.", insufficientEvidence: true, citations: [] });
      }
      const expression = buildSearchExpression(parsed.data.question);
      if (!expression) return res.json({ answer: "Please include a document term, name, date, amount or phrase so I can search accurately.", insufficientEvidence: true, citations: [] });
      const { data, error } = await req.supabase!.rpc("search_document_chunks", {
        query_text: expression,
        match_count: 12,
        filter_document_ids: parsed.data.documentIds?.length ? parsed.data.documentIds : null
      });
      if (error) throw error;
      const passages = (data ?? []).map((row: any) => ({
        content: row.content, page_number: row.page_number, document_name: row.document_name,
        chunk_id: row.chunk_id, document_id: row.document_id, version: row.version, rank: row.rank
      }));
      const evidenceAnswer = buildEvidenceAnswer(parsed.data.question, passages);
      if (parsed.data.mode !== "synthesis" || evidenceAnswer.insufficientEvidence || process.env.AI_SYNTHESIS_ENABLED !== "true") {
        return res.json({ ...evidenceAnswer, mode: "evidence" });
      }
      const sourceLimit = passages.slice(0, 8);
      let generated: Awaited<ReturnType<typeof synthesizeEvidence>>;
      try {
        generated = await synthesizeEvidence(parsed.data.question, sourceLimit.map((passage: any) => ({
          documentName: passage.document_name, page: passage.page_number, version: passage.version,
          excerpt: passage.content.slice(0, 2200)
        })));
      } catch (error) {
        console.error("AI synthesis unavailable; returning evidence-only answer.", error);
        return res.json({ ...evidenceAnswer, mode: "evidence", synthesisFallback: true });
      }
      const usedSourceNumbers = [...new Set([...generated.text.matchAll(/\\[(\\d+)\\]/g)].map((match) => Number(match[1])))];
      const hasInvalidSourceNumber = usedSourceNumbers.some((number) => !Number.isInteger(number) || number < 1 || number > sourceLimit.length);
      const validSourceNumbers = usedSourceNumbers.filter((number) => Number.isInteger(number) && number >= 1 && number <= sourceLimit.length);
      if (!generated.text || !validSourceNumbers.length || hasInvalidSourceNumber) {
        return res.json({ ...evidenceAnswer, mode: "evidence", synthesisFallback: true });
      }
      const citations = validSourceNumbers.map((number) => {
        const passage = sourceLimit[number - 1];
        return {
          documentId: passage.document_id, documentName: passage.document_name, version: passage.version,
          page: passage.page_number, excerpt: passage.content.slice(0, 1200), chunkId: passage.chunk_id
        };
      });
      const { error: usageError } = await req.supabase!.from("ai_usage_events").insert({
        owner_id: req.userId, provider: generated.provider, model: generated.model,
        prompt_tokens: generated.usage.promptTokens ?? null,
        completion_tokens: generated.usage.completionTokens ?? null,
        total_tokens: generated.usage.totalTokens ?? null
      });
      if (usageError) console.error("Could not record AI usage event", usageError);
      res.json({ answer: generated.text, citations, insufficientEvidence: false, mode: "synthesis", provider: generated.provider, model: generated.model });
    } catch (error) { next(error); }
  });

  app.delete("/api/documents/:id", auth, async (req: UserRequest, res, next) => {
    try {
      const supabase = req.supabase!;
      const id = req.params.id;
      const { data: document, error } = await supabase.from("documents").select("id,storage_key").eq("id", id).single();
      if (error || !document) return res.status(404).json({ error: { code: "NOT_FOUND", message: "Document not found." } });
      const { data: versions, error: versionError } = await supabase.from("document_versions").select("storage_key").eq("document_id", id);
      if (versionError) throw versionError;
      const { error: markError } = await supabase.from("documents").update({ status: "deleting" }).eq("id", id);
      if (markError) throw markError;
      const keys = [...new Set([document.storage_key, ...(versions ?? []).map((version: any) => version.storage_key)])];
      const { error: removeError } = await supabase.storage.from(bucket).remove(keys);
      if (removeError) throw removeError;
      const { error: deleteError } = await supabase.from("documents").delete().eq("id", id);
      if (deleteError) throw deleteError;
      res.status(204).end();
    } catch (error) { next(error); }
  });

  app.use((error: unknown, _req: Request, res: Response, _next: NextFunction) => {
    console.error(error);
    const message = error instanceof Error ? error.message : "Unexpected server error";
    const status = error instanceof multer.MulterError ? 413 : 500;
    res.status(status).json({ error: { code: status === 413 ? "UPLOAD_LIMIT" : "SERVER_ERROR", message: process.env.NODE_ENV === "production" ? "The request could not be completed." : message } });
  });
  return app;
}
