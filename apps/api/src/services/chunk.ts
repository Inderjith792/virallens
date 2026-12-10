import pdf from "pdf-parse";

export type ExtractedPage = { page: number; text: string };
export type TextChunk = { page: number; index: number; content: string };

const PAGE_SEPARATOR = "\u001eVIRALLENS_PAGE\u001e";

export async function extractPdfPages(buffer: Buffer): Promise<ExtractedPage[]> {
  const parsed = await pdf(buffer, {
    pagerender: async (pageData: any) => {
      const content = await pageData.getTextContent({ normalizeWhitespace: true, disableCombineTextItems: false });
      const text = content.items
        .map((item: any) => typeof item.str === "string" ? item.str : "")
        .join(" ")
        .replace(/[ \t]+/g, " ")
        .trim();
      return text + PAGE_SEPARATOR;
    }
  });
  return parsed.text
    .split(PAGE_SEPARATOR)
    .map((text: string, index: number) => ({ page: index + 1, text: text.replace(/\s+/g, " ").trim() }))
    .filter((page: ExtractedPage) => page.text.length > 0);
}

export function chunkPages(pages: ExtractedPage[], maxChars = 1800, overlap = 220): TextChunk[] {
  const chunks: TextChunk[] = [];
  for (const page of pages) {
    const text = page.text.replace(/\u0000/g, " ").trim();
    if (!text) continue;
    let start = 0;
    let index = 0;
    while (start < text.length) {
      let end = Math.min(start + maxChars, text.length);
      if (end < text.length) {
        const boundary = Math.max(
          text.lastIndexOf(". ", end),
          text.lastIndexOf("; ", end),
          text.lastIndexOf(" ", end)
        );
        if (boundary > start + Math.floor(maxChars * 0.65)) end = boundary + 1;
      }
      const content = text.slice(start, end).trim();
      if (content) chunks.push({ page: page.page, index: index++, content });
      if (end >= text.length) break;
      start = Math.max(start + 1, end - overlap);
    }
  }
  return chunks;
}

const STOP_WORDS = new Set(["a","an","and","are","as","at","be","been","being","by","can","could","did","do","does","for","from","has","have","how","i","in","into","is","it","its","may","me","of","on","or","our","please","should","that","the","their","them","there","these","this","to","was","we","were","what","when","where","which","who","why","will","with","would","you","your"]);

export function buildSearchExpression(question: string): string {
  const terms = [...new Set((question.toLowerCase().match(/[a-z0-9][a-z0-9'-]*/g) ?? [])
    .filter((term) => term.length > 1 && !STOP_WORDS.has(term)))].slice(0, 18);
  return terms.map((term) => term.replace(/'/g, "")).filter(Boolean).join(" OR ");
}

export function buildEvidenceAnswer(question: string, passages: Array<{
  content: string; page_number: number; document_name: string; chunk_id: string; document_id: string; version: number; rank?: number;
}>) {
  if (!passages.length) {
    return { answer: "I couldn't find supporting information in the selected documents. Try different wording or check whether the relevant document is selected.", insufficientEvidence: true, citations: [] };
  }
  const terms = [...new Set((question.toLowerCase().match(/[a-z0-9][a-z0-9'-]*/g) ?? [])
    .filter((term) => term.length > 2 && !STOP_WORDS.has(term)))];
  const ranked = passages.map((passage) => {
    const sentences = passage.content.match(/[^.!?\n]+[.!?]?/g) ?? [passage.content];
    const scored = sentences.map((sentence) => {
      const normalized = sentence.toLowerCase();
      const hits = terms.filter((term) => normalized.includes(term)).length;
      return { sentence: sentence.trim(), hits, score: hits / Math.max(terms.length, 1) };
    }).filter((item) => item.sentence.length > 0).sort((a, b) => b.hits - a.hits);
    return { passage, best: scored.slice(0, 2), score: scored[0]?.score ?? 0 };
  }).filter((item) => item.score > 0).sort((a, b) => b.score - a.score);
  if (!ranked.length) {
    return { answer: "I found text in the selected documents, but it does not contain enough matching evidence to answer this question reliably.", insufficientEvidence: true, citations: [] };
  }
  const selected = ranked.slice(0, 5);
  const answer = [
    "I found the following relevant evidence in your documents:",
    ...selected.map((item, index) => {
      const quote = item.best.slice(0, 2).map((entry) => entry.sentence).join(" ");
      return `\n${index + 1}. “${quote}” [${index + 1}]\n   — ${item.passage.document_name}, page ${item.passage.page_number}, version ${item.passage.version}`;
    }),
    "\nThese are source excerpts, not an interpretation of the document. Review the cited passages before making a decision."
  ].join("\n");
  return {
    answer,
    insufficientEvidence: false,
    citations: selected.map(({ passage }) => ({
      documentId: passage.document_id,
      documentName: passage.document_name,
      version: passage.version,
      page: passage.page_number,
      excerpt: passage.content.slice(0, 1200),
      chunkId: passage.chunk_id
    }))
  };
}
