import { config as loadEnv } from "dotenv";

loadEnv({ path: process.env.DOTENV_CONFIG_PATH ?? "../../.env.local" });

// Import the server only after dotenv has populated process.env.
// Static imports are evaluated before this module's body runs.
const { createApp } = await import("./server.js");

const port = Number(process.env.API_PORT ?? 4000);
const app = createApp();
app.listen(port, () => {
  console.log(`ViralLens API listening on http://localhost:${port}`);
});
