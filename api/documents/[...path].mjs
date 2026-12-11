import { createApp } from "../../apps/api/dist/server.js";

// Vercel's root API catch-all handles top-level endpoints. This explicit
// nested catch-all ensures document subroutes (upload-intent, complete-upload,
// versions, download, and DELETE /:id) are routed to the same Express app.
const app = createApp();

export const config = {
  maxDuration: 60
};

export default app;
