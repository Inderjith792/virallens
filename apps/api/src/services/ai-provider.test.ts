import test from "node:test";
import assert from "node:assert/strict";
import { synthesizeEvidence } from "./ai-provider.js";

test("OpenAI-compatible synthesis can use a self-hosted endpoint without a customer API key", async () => {
  const previous = {
    provider: process.env.AI_CHAT_PROVIDER, key: process.env.AI_CHAT_API_KEY,
    model: process.env.AI_CHAT_MODEL, base: process.env.AI_CHAT_BASE_URL
  };
  const originalFetch = globalThis.fetch;
  process.env.AI_CHAT_PROVIDER = "openai-compatible";
  delete process.env.AI_CHAT_API_KEY;
  process.env.AI_CHAT_MODEL = "local-model";
  process.env.AI_CHAT_BASE_URL = "http://localhost:8000/v1";
  let requestUrl = "";
  let requestHeaders: HeadersInit | undefined;
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    requestUrl = String(input);
    requestHeaders = init?.headers;
    return new Response(JSON.stringify({
      choices: [{ message: { content: "The contract requires thirty days notice [1]." } }],
      usage: { prompt_tokens: 10, completion_tokens: 8, total_tokens: 18 }
    }), { status: 200, headers: { "content-type": "application/json" } });
  }) as typeof fetch;
  try {
    const result = await synthesizeEvidence("What is the notice period?", [{
      documentName: "Agreement.pdf", page: 4, version: 2, excerpt: "Either party may terminate with thirty days notice."
    }]);
    assert.equal(requestUrl, "http://localhost:8000/v1/chat/completions");
    assert.equal(new Headers(requestHeaders).has("authorization"), false);
    assert.match(result.text, /thirty days notice/);
    assert.equal(result.provider, "openai-compatible");
    assert.equal(result.usage.totalTokens, 18);
  } finally {
    globalThis.fetch = originalFetch;
    if (previous.provider === undefined) delete process.env.AI_CHAT_PROVIDER; else process.env.AI_CHAT_PROVIDER = previous.provider;
    if (previous.key === undefined) delete process.env.AI_CHAT_API_KEY; else process.env.AI_CHAT_API_KEY = previous.key;
    if (previous.model === undefined) delete process.env.AI_CHAT_MODEL; else process.env.AI_CHAT_MODEL = previous.model;
    if (previous.base === undefined) delete process.env.AI_CHAT_BASE_URL; else process.env.AI_CHAT_BASE_URL = previous.base;
  }
});

test("hosted AI providers fail clearly when the server key is missing", async () => {
  const previousProvider = process.env.AI_CHAT_PROVIDER;
  const previousKey = process.env.AI_CHAT_API_KEY;
  process.env.AI_CHAT_PROVIDER = "openai";
  delete process.env.AI_CHAT_API_KEY;
  try {
    await assert.rejects(
      synthesizeEvidence("Question?", [{ documentName: "a.pdf", page: 1, version: 1, excerpt: "Evidence." }]),
      /AI_CHAT_API_KEY is not configured/
    );
  } finally {
    if (previousProvider === undefined) delete process.env.AI_CHAT_PROVIDER; else process.env.AI_CHAT_PROVIDER = previousProvider;
    if (previousKey === undefined) delete process.env.AI_CHAT_API_KEY; else process.env.AI_CHAT_API_KEY = previousKey;
  }
});
