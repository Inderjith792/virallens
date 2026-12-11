import { createApp } from "../../../../../apps/api/dist/server.js";

// Explicit Vercel function route: forward this endpoint to the shared Express API.
const app = createApp();

export const config = { maxDuration: 60 };
export default app;
