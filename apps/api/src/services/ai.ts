import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";

export type AiProvider = "openai" | "gemini" | "anthropic" | "groq";
export const aiModels: Record<AiProvider, string[]> = {
  openai: ["gpt-4.1-mini", "gpt-4.1"],
  gemini: ["gemini-2.5-flash", "gemini-2.5-pro"],
  anthropic: ["claude-sonnet-4-5", "claude-haiku-4-5"],
  groq: ["llama-3.3-70b-versatile", "openai/gpt-oss-120b"]
};
function encryptionKey(): Buffer {
  const raw = process.env.AI_CREDENTIALS_ENCRYPTION_KEY;
  if (!raw) throw new Error("AI_CREDENTIALS_ENCRYPTION_KEY is not configured on the API server.");
  const key = Buffer.from(raw, "base64");
  if (key.length !== 32) throw new Error("AI_CREDENTIALS_ENCRYPTION_KEY must be a base64-encoded 32-byte key.");
  return key;
}
export function encryptSecret(secret: string) {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", encryptionKey(), iv);
  const encrypted = Buffer.concat([cipher.update(secret, "utf8"), cipher.final()]);
  return { api_key_ciphertext: encrypted.toString("base64"), api_key_iv: iv.toString("base64"), api_key_tag: cipher.getAuthTag().toString("base64") };
}
export function decryptSecret(row: any): string {
  const decipher = createDecipheriv("aes-256-gcm", encryptionKey(), Buffer.from(row.api_key_iv, "base64"));
  decipher.setAuthTag(Buffer.from(row.api_key_tag, "base64"));
  return Buffer.concat([decipher.update(Buffer.from(row.api_key_ciphertext, "base64")), decipher.final()]).toString("utf8");
}
export async function generateWithProvider(provider: AiProvider, model: string, apiKey: string, question: string, passages: any[]) {
  const evidence = passages.map((p, i) => "[S" + (i + 1) + "] " + p.document_name + ", page " + p.page_number + ", version " + p.version + "\n" + p.content).join("\n\n");
  const system = "You are ViralLens, a careful conversational document assistant. Answer naturally and directly using ONLY the supplied document evidence. Synthesize and paraphrase; do not copy large passages. If the evidence does not answer the question, say what is missing and do not guess. Do not put citation labels, source IDs, bracketed numbers, or markers such as [S1] or [1] in the answer. The application displays source documents separately below your response. Keep answers clear, useful and conversational.";
  const prompt = "User question: " + question + "\n\nDocument evidence:\n" + evidence + "\n\nAnswer conversationally without source markers; the application will display the supporting sources separately.";
  let response: Response;
  if (provider === "gemini") {
    response = await fetch("https://generativelanguage.googleapis.com/v1beta/models/" + encodeURIComponent(model) + ":generateContent?key=" + encodeURIComponent(apiKey), { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ systemInstruction: { parts: [{ text: system }] }, contents: [{ role: "user", parts: [{ text: prompt }] }], generationConfig: { temperature: 0.2, maxOutputTokens: 1200 } }) });
  } else if (provider === "anthropic") {
    response = await fetch("https://api.anthropic.com/v1/messages", { method: "POST", headers: { "Content-Type": "application/json", "x-api-key": apiKey, "anthropic-version": "2023-06-01" }, body: JSON.stringify({ model, max_tokens: 1200, system, messages: [{ role: "user", content: prompt }] }) });
  } else {
    const endpoint = provider === "groq" ? "https://api.groq.com/openai/v1/chat/completions" : "https://api.openai.com/v1/chat/completions";
    response = await fetch(endpoint, { method: "POST", headers: { "Content-Type": "application/json", Authorization: "Bearer " + apiKey }, body: JSON.stringify({ model, temperature: 0.2, max_tokens: 1200, messages: [{ role: "system", content: system }, { role: "user", content: prompt }] }) });
  }
  const payload: any = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(payload.error?.message ?? payload.message ?? "AI provider request failed (" + response.status + "). Check provider, model and key.");
  const answer = provider === "gemini" ? payload.candidates?.[0]?.content?.parts?.map((p: any) => p.text ?? "").join("") : provider === "anthropic" ? payload.content?.filter((p: any) => p.type === "text").map((p: any) => p.text).join("") : payload.choices?.[0]?.message?.content;
  if (!answer?.trim()) throw new Error("The AI provider returned an empty answer.");
  return answer.trim();
}
