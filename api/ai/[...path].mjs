import { createApp } from "../../apps/api/dist/server.js";

// Route nested AI endpoints through the shared Express API application.
const app = createApp();

export const config = {
  maxDuration: 60
};

export default app;
