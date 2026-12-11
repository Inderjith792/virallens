import * as pdfjs from "pdfjs-dist/legacy/build/pdf.mjs";

export type ExtractedPage = { page: number; text: string };
export type TextChunk = { page: number; index: number; content: string };

export async function extractPdfPages(buffer: Buffer): Promise<ExtractedPage[]> {
  const document = await pdfjs.getDocument({
    data: new Uint8Array(buffer),
    useSystemFonts: true,
    isEvalSupported: false
  }).promise;
  const pages: ExtractedPage[] = [];
  try {
    for (let pageNumber = 1; pageNumber <= document.numPages; pageNumber += 1) {
      const page = await document.getPage(pageNumber);
      const content = await page.getTextContent();
      const items = content.items
        .filter((item: any) => typeof item.str === "string" && item.str.trim())
        .map((item: any) => ({
          text: item.str.trim(),
          x: Number(item.transform?.[4] ?? 0),
          y: Number(item.transform?.[5] ?? 0),
          width: Number(item.width ?? 0)
        }))
        .sort((a: any, b: any) => b.y - a.y || a.x - b.x);
      const lines: Array<{ y: number; items: typeof items }> = [];
      for (const item of items) {
        let line = lines.find((candidate) => Math.abs(candidate.y - item.y) <= 2.5);
        if (!line) { line = { y: item.y, items: [] }; lines.push(line); }
        line.items.push(item);
      }
      const text = lines.sort((a, b) => b.y - a.y).map((line) => {
        const ordered = line.items.sort((a: any, b: any) => a.x - b.x);
        let output = "";
        let previousRight: number | null = null;
        for (const item of ordered) {
          const gap = previousRight === null ? 0 : item.x - previousRight;
          output += (output ? (gap > 18 ? " | " : " ") : "") + item.text;
          previousRight = item.x + item.width;
        }
        return output.trim();
      }).filter(Boolean).join("\n");
      pages.push({ page: pageNumber, text: text.replace(/[ \t]+/g, " ").replace(/\n{3,}/g, "\n\n").trim() });
      page.cleanup();
    }
  } finally {
    await document.destroy();
  }
  return pages;
}

export function chunkPages(pages: ExtractedPage[], maxChars = 1800, overlap = 220): TextChunk[] {
  const chunks: TextChunk[] = [];
  // chunk_index is unique across an entire document version in PostgreSQL,
  // not merely within one page. Keep it monotonic across all readable pages.
  let nextChunkIndex = 0;
  for (const page of pages) {
    const text = page.text.replace(/\u0000/g, " ").replace(/[ \t]+/g, " ").trim();
    if (!text) continue;
    let start = 0;
    while (start < text.length) {
      let end = Math.min(start + maxChars, text.length);
      if (end < text.length) {
        const boundary = Math.max(text.lastIndexOf("\n", end), text.lastIndexOf(". ", end), text.lastIndexOf("; ", end), text.lastIndexOf(" ", end));
        if (boundary > start + Math.floor(maxChars * 0.65)) end = boundary + 1;
      }
      const content = text.slice(start, end).trim();
      if (content) chunks.push({ page: page.page, index: nextChunkIndex++, content });
      if (end >= text.length) break;
      start = Math.max(start + 1, end - overlap);
    }
  }
  return chunks;
}

const STOP_WORDS = new Set(["a","an","and","are","as","at","be","been","being","by","can","could","did","do","does","for","from","has","have","how","i","in","into","is","it","its","may","me","of","on","or","our","please","should","that","the","their","them","there","these","this","to","was","we","were","what","when","where","which","who","why","will","with","would","you","your"]);

export function isSummaryRequest(question: string): boolean {
  return /summar(?:y|ize|ise|izing|ising)|overview|key points|main points|main ideas/i.test(question);
}

export function buildSearchExpression(question: string): string {
  // Summary intent must retrieve the selected document's full indexed text,
  // not search for the literal word "summarise" inside the document.
  if (isSummaryRequest(question)) return "";
  const terms = [...new Set((question.toLowerCase().match(/[a-z0-9][a-z0-9'-]*/g) ?? [])
    .filter((term) => term.length > 1 && !STOP_WORDS.has(term)))].slice(0, 18);
  return terms.map((term) => term.replace(/'/g, "")).filter(Boolean).join(" OR ");
}

function stemForMatch(term: string): string {
  if (term.length > 6 && term.endsWith("ation")) return term.slice(0, -5);
  if (term.length > 5 && term.endsWith("ing")) return term.slice(0, -3);
  if (term.length > 4 && term.endsWith("ed")) return term.slice(0, -2);
  if (term.length > 4 && term.endsWith("es")) return term.slice(0, -2);
  if (term.length > 3 && term.endsWith("s")) return term.slice(0, -1);
  return term;
}

function buildExtractiveSummary(passages: Array<{
  content: string; page_number: number; document_name: string; chunk_id: string; document_id: string; version: number; rank?: number;
}>) {
  const candidates = passages.flatMap((passage) => passage.content
    .split(/(?<=[.!?])\s+|\n+/)
    .map((sentence) => sentence.trim())
    .filter((sentence) => sentence.length >= 45)
    .map((sentence) => ({ sentence, passage })));
  const seen = new Set<string>();
  const selected = candidates.filter(({ sentence }) => {
    const key = sentence.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
    if (!key || seen.has(key)) return false;
    seen.add(key);
    return true;
  }).slice(0, 8);
  if (!selected.length) return {
    answer: "The selected document is indexed, but it does not contain enough readable sentence-level text to produce an extractive summary.",
    insufficientEvidence: true,
    citations: []
  };
  return {
    answer: [
      "Extractive overview based on the selected document (source wording preserved):",
      ...selected.map(({ sentence, passage }, index) =>
        "\n" + (index + 1) + ". “" + sentence + "” — " + passage.document_name +
        ", page " + passage.page_number + ", version " + passage.version
      ),
      "\nThis is an extractive overview, not an AI-generated interpretation."
    ].join("\n"),
    insufficientEvidence: false,
    // One citation per source chunk, even when the extractive summary
    // selects multiple sentences from that same passage.
    citations: [...new Map(selected.map(({ sentence, passage }) => [passage.chunk_id, {
      documentId: passage.document_id, documentName: passage.document_name, version: passage.version,
      page: passage.page_number, excerpt: sentence.slice(0, 1200), chunkId: passage.chunk_id
    }])).values()]
  };
}

export function buildEvidenceAnswer(question: string, passages: Array<{
  content: string; page_number: number; document_name: string; chunk_id: string; document_id: string; version: number; rank?: number;
}>) {
  if (!passages.length) return {
    answer: "I couldn't find supporting information in the selected documents. Try different wording or check whether the relevant document is selected.",
    insufficientEvidence: true, citations: []
  };
  if (isSummaryRequest(question)) return buildExtractiveSummary(passages);
  const terms = [...new Set((question.toLowerCase().match(/[a-z0-9][a-z0-9'-]*/g) ?? [])
    .filter((term) => term.length > 2 && !STOP_WORDS.has(term)).map(stemForMatch))];
  const ranked = passages.map((passage) => {
    const sentences = passage.content.split(/(?<=[.!?])\s+|\n+/).filter(Boolean);
    const scored = sentences.map((sentence) => {
      const normalized = sentence.toLowerCase();
      const hits = terms.filter((term) => normalized.includes(term)).length;
      return { sentence: sentence.trim(), hits };
    }).filter((item) => item.sentence.length > 0).sort((a, b) => b.hits - a.hits);
    return { passage, best: scored.slice(0, 2), hits: scored[0]?.hits ?? 0 };
  }).filter((item) => item.hits >= Math.min(2, Math.max(1, terms.length))).sort((a, b) => b.hits - a.hits);
  if (!ranked.length) return {
    answer: "I found related text, but not enough matching evidence to answer this question reliably. ViralLens won't infer the missing information.",
    insufficientEvidence: true, citations: []
  };
  const selected = ranked.slice(0, 5);
  const answer = [
    "I found the following relevant evidence in your documents:",
    ...selected.map((item, index) => {
      const quote = item.best.slice(0, 2).map((entry) => entry.sentence).join(" ");
      return "\n" + (index + 1) + ". “" + quote + "”\n   — " + item.passage.document_name + ", page " + item.passage.page_number + ", version " + item.passage.version;
    }),
    "\nThese are source excerpts, not an interpretation of the document. Review the cited passages before making a decision."
  ].join("\n");
  return {
    answer, insufficientEvidence: false,
    citations: selected.map(({ passage }) => ({
      documentId: passage.document_id, documentName: passage.document_name, version: passage.version,
      page: passage.page_number, excerpt: passage.content.slice(0, 1200), chunkId: passage.chunk_id
    }))
  };
}
