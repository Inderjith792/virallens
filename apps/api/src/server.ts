import express, { type Request, type Response, type NextFunction } from "express";
import cors from "cors";
import helmet from "helmet";
import morgan from "morgan";
import multer from "multer";
import rateLimit from "express-rate-limit";
import { createHash, randomUUID } from "node:crypto";
import { aiModels, decryptSecret, encryptSecret, generateWithProvider, type AiProvider } from "./services/ai.js";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { chatRequestSchema } from "@virallens/shared";
import { buildEvidenceAnswer, buildSearchExpression, isSummaryRequest } from "./services/chunk.js";

type UserRequest = Request & { supabase?: SupabaseClient; userId?: string; userEmail?: string };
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
    const token = req.headers.authorization?.replace(/^Bearer\\s+/i, "");
    if (!token) return res.status(401).json({ error: { code: "AUTH_REQUIRED", message: "Sign in to continue." } });
    const supabase = clientFor(token);
    const { data, error } = await supabase.auth.getUser(token);
    if (error || !data.user) return res.status(401).json({ error: { code: "INVALID_SESSION", message: "Your session is invalid or expired." } });
    req.supabase = supabase;
    req.userId = data.user.id;
    if (data.user.email) req.userEmail = data.user.email.toLowerCase();
    else delete req.userEmail;
    next();
  } catch (error) { next(error); }
}

const platformOwnerEmail = (process.env.PLATFORM_OWNER_EMAIL ?? "").trim().toLowerCase();
function requirePlatformOwner(req: UserRequest, res: Response) {
  if (!platformOwnerEmail || req.userEmail !== platformOwnerEmail) {
    res.status(403).json({ error: { code: "OWNER_ONLY", message: "This control is available only to the ViralLens platform owner." } });
    return false;
  }
  return true;
}
function platformAdmin() {
  const url = process.env.SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) throw new Error("SUPABASE_SERVICE_ROLE_KEY is required for centrally managed AI settings.");
  return createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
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

  // Allow the configured frontend origin(s). In local development, always allow
  // the standard Next.js origins so a stale/missing WEB_URL cannot break the app.
  const configuredOrigins = (process.env.WEB_URL ?? "")
    .split(",")
    .map((origin) => {
      const value = origin.trim();
      return value.endsWith("/") ? value.slice(0, -1) : value;
    })
    .filter(Boolean);
  const localDevelopmentOrigins = process.env.NODE_ENV === "production"
    ? []
    : ["http://localhost:3000", "http://127.0.0.1:3000"];
  const allowedOrigins = new Set([...configuredOrigins, ...localDevelopmentOrigins]);
  app.use(cors({
    origin: (origin, callback) => {
      if (!origin || allowedOrigins.has(origin)) return callback(null, true);
      return callback(null, false);
    },
    credentials: true
  }));
  app.use(express.json({ limit: "1mb" }));
  app.use(morgan("tiny"));
  app.get("/health", (_req, res) => res.json({ status: "ok", service: "virallens-api", answerMode: "evidence-extraction", ocrEnabled: process.env.OCR_ENABLED !== "false" }));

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

  // Large PDFs are uploaded directly to private Supabase Storage so they do not
  // pass through Vercel's serverless request-body limit.
  app.post("/api/documents/upload-intent", auth, uploadLimiter, async (req: UserRequest, res, next) => {
    try {
      const name = String(req.body?.name ?? "").replace(/[\\/]/g, "_").trim().slice(0, 180);
      const size = Number(req.body?.size);
      const documentId = req.body?.documentId ? String(req.body.documentId) : randomUUID();
      if (!name || !name.toLowerCase().endsWith(".pdf") || !Number.isSafeInteger(size) || size < 1 || size > Number(process.env.MAX_UPLOAD_BYTES ?? 25 * 1024 * 1024)) {
        return res.status(400).json({ error: { code: "INVALID_UPLOAD", message: "Choose a PDF within the configured upload limit." } });
      }
      const owner = req.userId!;
      if (req.body?.documentId) {
        const { data: document, error } = await req.supabase!.from("documents").select("id,status").eq("id", documentId).single();
        if (error || !document) return res.status(404).json({ error: { code: "NOT_FOUND", message: "Document not found." } });
        if (document.status === "deleting") return res.status(409).json({ error: { code: "DOCUMENT_DELETING", message: "This document is being deleted and cannot accept a new version." } });
      } else {
        const { count, error } = await req.supabase!.from("documents").select("id", { count: "exact", head: true });
        if (error) throw error;
        if ((count ?? 0) >= Number(process.env.MAX_DOCUMENTS_PER_USER ?? 100)) {
          return res.status(429).json({ error: { code: "DOCUMENT_QUOTA", message: "Your workspace has reached its document limit." } });
        }
      }
      const storageKey = req.body?.documentId
        ? `${owner}/${documentId}/${randomUUID()}.pdf`
        : `${owner}/${documentId}/v1.pdf`;
      res.json({ documentId, storageKey, name, size });
    } catch (error) { next(error); }
  });

  app.post("/api/documents/complete-upload", auth, uploadLimiter, async (req: UserRequest, res, next) => {
    const storageKey = String(req.body?.storageKey ?? "");
    const documentId = String(req.body?.documentId ?? "");
    const name = String(req.body?.name ?? "").replace(/[\\/]/g, "_").trim().slice(0, 180);
    const sha256 = String(req.body?.sha256 ?? "").toLowerCase();
    let versionId: string | undefined;
    let createdDocument = false;
    try {
      const owner = req.userId!;
      if (!documentId || !name || !/^[a-f0-9]{64}$/.test(sha256) || !storageKey.startsWith(`${owner}/${documentId}/`) || !storageKey.endsWith(".pdf")) {
        return res.status(400).json({ error: { code: "INVALID_UPLOAD", message: "The uploaded PDF metadata is invalid." } });
      }
      const isFirstVersion = storageKey === `${owner}/${documentId}/v1.pdf`;
      if (isFirstVersion) {
        const { data: existing } = await req.supabase!.from("documents").select("id").eq("id", documentId).maybeSingle();
        if (existing) return res.status(409).json({ error: { code: "DOCUMENT_EXISTS", message: "This document upload has already been finalized." } });
      } else {
        const { data: existingDocument, error: existingDocumentError } = await req.supabase!.from("documents").select("id").eq("id", documentId).single();
        if (existingDocumentError || !existingDocument) return res.status(404).json({ error: { code: "NOT_FOUND", message: "Document not found." } });
        const { data: existingVersion, error: existingVersionError } = await req.supabase!.from("document_versions").select("id").eq("storage_key", storageKey).maybeSingle();
        if (existingVersionError) throw existingVersionError;
        if (existingVersion) return res.status(409).json({ error: { code: "UPLOAD_ALREADY_FINALIZED", message: "This version upload has already been finalized." } });
      }
      const { data: file, error: downloadError } = await req.supabase!.storage.from(bucket).download(storageKey);
      if (downloadError || !file) throw downloadError ?? new Error("Uploaded PDF could not be verified in private storage.");
      const buffer = Buffer.from(await file.arrayBuffer());
      if (buffer.length > Number(process.env.MAX_UPLOAD_BYTES ?? 25 * 1024 * 1024)) throw new Error("The uploaded PDF exceeds the configured size limit.");
      if (!buffer.subarray(0, 1024).toString("latin1").includes("%PDF-")) throw new Error("The uploaded file is not a valid PDF.");
      const actualHash = createHash("sha256").update(buffer).digest("hex");
      if (actualHash !== sha256) throw new Error("The uploaded PDF failed its integrity check.");

      if (isFirstVersion) {
        const { count, error: countError } = await req.supabase!.from("documents").select("id", { count: "exact", head: true });
        if (countError) throw countError;
        if ((count ?? 0) >= Number(process.env.MAX_DOCUMENTS_PER_USER ?? 100)) throw new Error("Your workspace has reached its document limit.");
        const { error } = await req.supabase!.from("documents").insert({
          id: documentId, owner_id: owner, name, mime_type: "application/pdf",
          storage_key: storageKey, status: "processing", active_version: null
        });
        if (error) throw error;
        createdDocument = true;
        versionId = randomUUID();
        const { error: versionError } = await req.supabase!.from("document_versions").insert({
          id: versionId, document_id: documentId, version: 1, storage_key: storageKey,
          sha256: actualHash, status: "processing"
        });
        if (versionError) throw versionError;
      } else {
        const { data: document, error: documentError } = await req.supabase!.from("documents").select("id,status").eq("id", documentId).single();
        if (documentError || !document) return res.status(404).json({ error: { code: "NOT_FOUND", message: "Document not found." } });
        if (document.status === "deleting") return res.status(409).json({ error: { code: "DOCUMENT_DELETING", message: "This document is being deleted." } });
        const { data: reservation, error: reservationError } = await req.supabase!.rpc("reserve_document_version", {
          target_document_id: documentId, target_storage_key: storageKey, target_sha256: actualHash
        });
        if (reservationError) throw reservationError;
        const allocated = reservation?.[0];
        if (!allocated?.version_id || !allocated?.version_number) throw new Error("Could not reserve a document version.");
        versionId = allocated.version_id;
      }
      const { error: jobError } = await req.supabase!.from("document_ingestion_jobs").insert({
        owner_id: owner, document_id: documentId, version_id: versionId, storage_key: storageKey
      });
      if (jobError) throw jobError;
      if (createdDocument) {
        res.status(202).json({ document: { id: documentId, name, status: "processing", active_version: null }, status: "queued" });
      } else {
        const { data: version } = await req.supabase!.from("document_versions").select("version").eq("id", versionId).single();
        res.status(202).json({ documentId, version: version?.version, status: "queued" });
      }
    } catch (error) {
      if (versionId) await req.supabase!.from("document_versions").delete().eq("id", versionId);
      if (createdDocument) await req.supabase!.from("documents").delete().eq("id", documentId);
      await req.supabase!.storage.from(bucket).remove([storageKey]);
      next(error);
    }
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

  app.get("/api/ai/settings", auth, async (req: UserRequest, res, next) => {
    try {
      if (!requirePlatformOwner(req, res)) return;
      const { data, error } = await platformAdmin().from("platform_ai_settings").select("provider,model,updated_at").eq("id", 1).maybeSingle();
      if (error) throw error;
      res.json({ settings: data ? { ...data, configured: true } : { provider: "groq", model: "", configured: false } });
    } catch (error) { next(error); }
  });

  app.post("/api/ai/models", auth, async (req: UserRequest, res, next) => {
    try {
      if (!requirePlatformOwner(req, res)) return;
      const provider = req.body?.provider as AiProvider;
      if (!Object.prototype.hasOwnProperty.call(aiModels, provider)) return res.status(400).json({ error: { code: "INVALID_PROVIDER", message: "Choose a supported AI provider." } });
      let apiKey = String(req.body?.apiKey ?? "").trim();
      if (!apiKey) {
        const { data: saved, error: savedError } = await platformAdmin().from("platform_ai_settings").select("*").eq("id", 1).maybeSingle();
        if (savedError) throw savedError;
        if (!saved || saved.provider !== provider) return res.status(400).json({ error: { code: "API_KEY_REQUIRED", message: "Enter a key for this provider, or select your already configured provider." } });
        apiKey = decryptSecret(saved);
      }
      if (apiKey.length < 12 || apiKey.length > 500) return res.status(400).json({ error: { code: "INVALID_API_KEY", message: "The configured provider key is invalid. Replace it to continue." } });
      let endpoint: string;
      let headers: Record<string, string>;
      if (provider === "gemini") { endpoint = "https://generativelanguage.googleapis.com/v1beta/models?key=" + encodeURIComponent(apiKey); headers = {}; }
      else if (provider === "anthropic") { endpoint = "https://api.anthropic.com/v1/models?limit=100"; headers = { "x-api-key": apiKey, "anthropic-version": "2023-06-01" }; }
      else { endpoint = provider === "groq" ? "https://api.groq.com/openai/v1/models" : "https://api.openai.com/v1/models"; headers = { Authorization: "Bearer " + apiKey }; }
      const response = await fetch(endpoint, { headers, signal: AbortSignal.timeout(15000) });
      const payload: any = await response.json().catch(() => ({}));
      if (!response.ok) return res.status(response.status === 401 || response.status === 403 ? 401 : 502).json({ error: { code: "MODEL_DISCOVERY_FAILED", message: payload.error?.message ?? payload.message ?? "Provider rejected the model-list request." } });
      const rows: any[] = payload.models ?? payload.data ?? [];
      const models = rows.filter((item: any) => {
        const id = String(item.name ?? item.id ?? "");
        if (!id) return false;
        if (provider === "gemini") return (item.supportedGenerationMethods ?? []).includes("generateContent");
        if (provider === "anthropic") return !item.type || item.type === "model";
        return !/(embed|whisper|dall-e|moderation|tts|transcri|realtime|audio|image)/i.test(id);
      }).map((item: any) => ({ value: String(item.name ?? item.id).replace(/^models\\//, ""), label: String(item.displayName ?? item.id ?? item.name).replace(/^models\\//, "") }));
      res.json({ provider, models, count: models.length, fetchedAt: new Date().toISOString() });
    } catch (error) { next(error); }
  });

  app.put("/api/ai/settings", auth, async (req: UserRequest, res, next) => {
    try {
      if (!requirePlatformOwner(req, res)) return;
      const provider = req.body?.provider as AiProvider;
      const model = String(req.body?.model ?? "");
      const apiKey = String(req.body?.apiKey ?? "").trim();
      if (!Object.prototype.hasOwnProperty.call(aiModels, provider) || !model || model.length > 200) return res.status(400).json({ error: { code: "INVALID_AI_CONFIG", message: "Choose a provider and model." } });
      const admin = platformAdmin();
      const { data: existing, error: existingError } = await admin.from("platform_ai_settings").select("*").eq("id", 1).maybeSingle();
      if (existingError) throw existingError;
      let encrypted: ReturnType<typeof encryptSecret>;
      if (apiKey) {
        if (apiKey.length < 12 || apiKey.length > 500) return res.status(400).json({ error: { code: "INVALID_API_KEY", message: "Enter a valid API key." } });
        encrypted = encryptSecret(apiKey);
      } else if (existing && existing.provider === provider) {
        encrypted = { api_key_ciphertext: existing.api_key_ciphertext, api_key_iv: existing.api_key_iv, api_key_tag: existing.api_key_tag };
      } else {
        return res.status(400).json({ error: { code: "API_KEY_REQUIRED", message: "Enter an API key when configuring a new provider." } });
      }
      const { error } = await admin.from("platform_ai_settings").upsert({ id: 1, provider, model, ...encrypted, updated_at: new Date().toISOString() }, { onConflict: "id" });
      if (error) throw error;
      res.json({ settings: { provider, model, configured: true } });
    } catch (error) { next(error); }
  });

  app.delete("/api/ai/settings", auth, async (req: UserRequest, res, next) => {
    try {
      if (!requirePlatformOwner(req, res)) return;
      const { error } = await platformAdmin().from("platform_ai_settings").delete().eq("id", 1);
      if (error) throw error;
      res.json({ settings: { configured: false } });
    } catch (error) { next(error); }
  });

  app.post("/api/ai/test", auth, async (req: UserRequest, res, next) => {
    try {
      if (!requirePlatformOwner(req, res)) return;
      const { data, error } = await platformAdmin().from("platform_ai_settings").select("*").eq("id", 1).maybeSingle();
      if (error) throw error;
      if (!data) return res.status(400).json({ error: { code: "AI_NOT_CONFIGURED", message: "Save the platform AI provider first." } });
      await generateWithProvider(data.provider as AiProvider, data.model, decryptSecret(data), "Reply with: ViralLens connection successful.", [{ document_name: "Connection test", page_number: 1, version: 1, content: "This is a provider connectivity test." }]);
      res.json({ success: true, provider: data.provider, model: data.model });
    } catch (error) { next(error); }
  });

  app.post("/api/chat", auth, chatLimiter, async (req: UserRequest, res, next) => {
    try {
      const parsed = chatRequestSchema.safeParse(req.body);
      if (!parsed.success) return res.status(400).json({ error: { code: "INVALID_REQUEST", message: "Provide a valid question and document selection." } });
      if (parsed.data.documentIds && parsed.data.documentIds.length === 0) {
        return res.json({ answer: "Select at least one document before asking a question.", insufficientEvidence: true, citations: [], mode: "evidence" });
      }
      if (/^(hi|hello|hey|good morning|good afternoon|good evening|how are you|thanks|thank you)[!.?\\s]*$/i.test(parsed.data.question.trim())) {
        return res.json({ answer: "Hey! 👋 I'm here and ready to explore your documents with you. Ask me to explain a section, compare details, find a specific fact, or summarise the document. I'll ground document answers in your sources and show where the information came from.", insufficientEvidence: false, citations: [], mode: "conversation" });
      }
      const expression = buildSearchExpression(parsed.data.question);
      if (!expression && !isSummaryRequest(parsed.data.question)) return res.json({ answer: "Please include a document term, name, date, amount or phrase so I can search accurately.", insufficientEvidence: true, citations: [], mode: "evidence" });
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
      const evidence = buildEvidenceAnswer(parsed.data.question, passages);
      if (!passages.length) return res.json({ ...evidence, mode: "evidence" });
      const { data: aiSettings, error: settingsError } = await platformAdmin().from("platform_ai_settings").select("*").eq("id", 1).maybeSingle();
      if (settingsError) throw settingsError;
      if (!aiSettings) return res.json({ ...evidence, mode: "evidence", aiConfigured: false });
      try {
        const answer = await generateWithProvider(aiSettings.provider as AiProvider, aiSettings.model, decryptSecret(aiSettings), parsed.data.question, passages);
        return res.json({ answer, insufficientEvidence: false, citations: passages.map((p: any) => ({ documentId: p.document_id, documentName: p.document_name, version: p.version, page: p.page_number, excerpt: p.content.slice(0, 1200), chunkId: p.chunk_id })), mode: "ai", provider: aiSettings.provider });
      } catch (providerError) {
        console.error("AI generation failed; returning evidence fallback:", providerError);
        return res.json({ ...evidence, mode: "evidence", aiError: providerError instanceof Error ? providerError.message : "AI provider failed." });
      }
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
