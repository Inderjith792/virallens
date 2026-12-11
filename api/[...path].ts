import { createApp } from "../apps/api/src/server.js";

// Vercel invokes this Express application as a Node.js serverless function.
// Keeping the existing Express app avoids duplicating authentication and API logic.
const app = createApp();

export const config = {
  maxDuration: 60
};

export default app;
