import { createCanvas, DOMMatrix, ImageData, Path2D } from "@napi-rs/canvas";
import { createWorker } from "tesseract.js";

const MAX_OCR_PAGES = Number(process.env.OCR_MAX_PAGES ?? 40);
const RENDER_SCALE = Math.min(2, Math.max(1, Number(process.env.OCR_RENDER_SCALE ?? 1.5)));

export async function recognizePdfPages(buffer: Buffer, pageNumbers: number[]): Promise<Map<number, string>> {
  const output = new Map<number, string>();
  if (process.env.OCR_ENABLED === "false" || pageNumbers.length === 0) return output;
  if (pageNumbers.length > MAX_OCR_PAGES) {
    throw new Error(`OCR page limit exceeded. This PDF needs OCR on ${pageNumbers.length} pages; the configured limit is ${MAX_OCR_PAGES}.`);
  }

  const globals = globalThis as typeof globalThis & {
    DOMMatrix?: typeof DOMMatrix; ImageData?: typeof ImageData; Path2D?: typeof Path2D;
  };
  globals.DOMMatrix ??= DOMMatrix;
  globals.ImageData ??= ImageData;
  globals.Path2D ??= Path2D;

  const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
  const document = await pdfjs.getDocument({ data: new Uint8Array(buffer), useSystemFonts: true }).promise;
  const worker = await createWorker(process.env.OCR_LANGUAGE ?? "eng");
  try {
    for (const pageNumber of pageNumbers) {
      const page = await document.getPage(pageNumber);
      const viewport = page.getViewport({ scale: RENDER_SCALE });
      const canvas = createCanvas(Math.ceil(viewport.width), Math.ceil(viewport.height));
      const context = canvas.getContext("2d");
      await page.render({ canvas: canvas as any, canvasContext: context as any, viewport }).promise;
      const result = await worker.recognize(canvas.toBuffer("image/png"));
      const text = result.data.text.replace(/\r/g, "").replace(/[ \t]+/g, " ").replace(/\n{3,}/g, "\n\n").trim();
      output.set(pageNumber, text);
      page.cleanup();
    }
  } finally {
    await worker.terminate();
    await document.destroy();
  }
  return output;
}
