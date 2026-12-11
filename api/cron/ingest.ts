import { processNextJob } from "../../apps/api/src/worker.js";

export const config = {
  maxDuration: 60
};

export default async function handler(req: any, res: any) {
  if (req.method !== "GET") {
    res.setHeader("Allow", "GET");
    return res.status(405).json({ error: "Method not allowed" });
  }

  const secret = process.env.CRON_SECRET;
  if (!secret || req.headers.authorization !== `Bearer ${secret}`) {
    return res.status(401).json({ error: "Unauthorized" });
  }

  try {
    const processed = await processNextJob();
    return res.status(200).json({ ok: true, processed });
  } catch (error) {
    console.error("Scheduled ingestion failed:", error);
    return res.status(500).json({
      ok: false,
      error: error instanceof Error ? error.message : "Ingestion failed"
    });
  }
}
