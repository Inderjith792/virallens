import { z } from "zod";

export const documentStatusSchema = z.enum(["uploaded", "processing", "ready", "failed", "deleting"]);
export type DocumentStatus = z.infer<typeof documentStatusSchema>;

export const sourceCitationSchema = z.object({
  documentId: z.string().uuid(),
  documentName: z.string(),
  version: z.number().int().positive(),
  page: z.number().int().positive(),
  excerpt: z.string().min(1).max(1200),
  chunkId: z.string().uuid()
});
export type SourceCitation = z.infer<typeof sourceCitationSchema>;

export const chatRequestSchema = z.object({
  question: z.string().trim().min(2).max(4000),
  documentIds: z.array(z.string().uuid()).max(100).optional(),
  mode: z.enum(["evidence", "synthesis"]).default("evidence")
});
export type ChatRequest = z.infer<typeof chatRequestSchema>;

export interface ChatResponse {
  answer: string;
  citations: SourceCitation[];
  insufficientEvidence: boolean;
}

export interface ApiError {
  error: { code: string; message: string };
}
