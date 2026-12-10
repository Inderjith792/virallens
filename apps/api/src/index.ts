import "dotenv/config";
import { createApp } from "./server.js";

const port = Number(process.env.API_PORT ?? 4000);
const app = createApp();
app.listen(port, () => {
  console.log(`ViralLens API listening on http://localhost:${port}`);
});
