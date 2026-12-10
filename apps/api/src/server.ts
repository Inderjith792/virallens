import express, { type NextFunction, type Request, type Response } from "express";
import cors from "cors";
import helmet from "helmet";
import morgan from "morgan";
import { z } from "zod";
import { chatRequestSchema } from "@virallens/shared";

export interface AuthenticatedRequest extends Request {
  userId?: string;
}

export function createApp() {
  const app = express();
  app.disable("x-powered-by");
  app.use(helmet());
  app.use(cors({ origin: process.env.WEB_URL ?? "http://localhost:3000", credentials: true }));
  app.use(express.json({ limit: "1mb" }));
  app.use(morgan("tiny"));

  app.get("/health", (_req, res) => res.json({ status: "ok", service: "virallens-api" }));

  // Authentication middleware is deliberately fail-closed until the session adapter is configured.
  // Never accept a user ID from request body, query string, or headers as identity.
  const requireUser = (_req: Request, res: Response, next: NextFunction) => {
    res.status(401).json({ error: { code: "AUTH_REQUIRED", message: "Sign in to continue." } });
  };

  app.get("/api/documents", requireUser, (_req, res) => res.json({ documents: [] }));

  app.post("/api/chat", requireUser, (req, res) => {
    const parsed = chatRequestSchema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: { code: "INVALID_REQUEST", message: "Provide a valid question." } });
    return res.status(501).json({ error: { code: "RAG_NOT_CONFIGURED", message: "Connect the database and AI provider to enable document chat." } });
  });

  app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    console.error(err);
    if (err instanceof z.ZodError) return res.status(400).json({ error: { code: "INVALID_REQUEST", message: "Invalid request." } });
    return res.status(500).json({ error: { code: "INTERNAL_ERROR", message: "An unexpected server error occurred." } });
  });
  return app;
}
