import { createApp } from "../apps/api/dist/server.js";

// Load the compiled ESM API entrypoint. Importing src/server.js from a
// TypeScript Vercel function causes a CommonJS/ESM runtime mismatch.
const app = createApp();

export const config = {
  maxDuration: 60
};

export default app;
