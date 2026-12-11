import test from "node:test";
import assert from "node:assert/strict";
import { buildEvidenceAnswer, buildSearchExpression, chunkPages, isSummaryRequest } from "./chunk.js";

test("query parser removes common question words", () => {
  assert.equal(buildSearchExpression("What is the termination notice period?"), "termination OR notice OR period");
});

test("chunking keeps page identity and respects size", () => {
  const chunks = chunkPages([{ page: 4, text: "alpha ".repeat(900) }], 500, 50);
  assert.ok(chunks.length > 1);
  assert.ok(chunks.every((chunk) => chunk.page === 4 && chunk.content.length <= 500));
});

test("chunk indices are globally unique across multiple pages", () => {
  const chunks = chunkPages([
    { page: 1, text: "first page content ".repeat(80) },
    { page: 2, text: "second page content ".repeat(80) },
    { page: 3, text: "third page content ".repeat(80) }
  ], 200, 20);
  assert.ok(chunks.length > 3);
  assert.deepEqual(chunks.map((chunk) => chunk.index), Array.from({ length: chunks.length }, (_, index) => index));
  assert.equal(new Set(chunks.map((chunk) => chunk.index)).size, chunks.length);
  assert.deepEqual([...new Set(chunks.map((chunk) => chunk.page))], [1, 2, 3]);
});

test("summary intent requests broad document retrieval", () => {
  assert.equal(isSummaryRequest("Summarise this document"), true);
  assert.equal(isSummaryRequest("Give me an overview and key points"), true);
  assert.equal(buildSearchExpression("Summarise this document"), "");
});

test("summary answer returns extractive sentences with page citations", () => {
  const result = buildEvidenceAnswer("Summarize this document", [
    {
      content: "ViralLens is a document intelligence application that extracts searchable text from uploaded PDF files. It stores page-aware evidence for later retrieval.",
      page_number: 1, document_name: "Product Brief.pdf", chunk_id: "chunk-1",
      document_id: "doc-1", version: 1
    },
    {
      content: "Users can ask questions about selected documents. Answers must be supported by passages and page-level citations.",
      page_number: 2, document_name: "Product Brief.pdf", chunk_id: "chunk-2",
      document_id: "doc-1", version: 1
    }
  ]);
  assert.equal(result.insufficientEvidence, false);
  assert.match(result.answer, /Extractive overview/);
  assert.match(result.answer, /page 1/);
  assert.match(result.answer, /page 2/);
  assert.equal(result.citations.length, 2);
});

test("answer engine abstains when evidence is unrelated", () => {
  const result = buildEvidenceAnswer("What is the termination notice period?", [{
    content: "The registered office is in Chennai.", page_number: 2, document_name: "Agreement.pdf",
    chunk_id: "00000000-0000-4000-8000-000000000001", document_id: "00000000-0000-4000-8000-000000000002", version: 1
  }]);
  assert.equal(result.insufficientEvidence, true);
  assert.equal(result.citations.length, 0);
});

test("answer engine quotes evidence and preserves source coordinates", () => {
  const result = buildEvidenceAnswer("What is the termination notice period?", [{
    content: "Either party may terminate this agreement by giving thirty days written notice.", page_number: 7,
    document_name: "Agreement.pdf", chunk_id: "00000000-0000-4000-8000-000000000001",
    document_id: "00000000-0000-4000-8000-000000000002", version: 2
  }]);
  assert.equal(result.insufficientEvidence, false);
  assert.match(result.answer, /thirty days written notice/);
  assert.match(result.answer, /page 7, version 2/);
  assert.equal(result.citations.length, 1);
});
