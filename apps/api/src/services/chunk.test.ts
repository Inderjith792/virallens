import test from "node:test";
import assert from "node:assert/strict";
import { buildEvidenceAnswer, buildSearchExpression, chunkPages } from "./chunk.js";

test("query parser removes common question words", () => {
  assert.equal(buildSearchExpression("What is the termination notice period?"), "termination OR notice OR period");
});

test("chunking keeps page identity and respects size", () => {
  const chunks = chunkPages([{ page: 4, text: "alpha ".repeat(900) }], 500, 50);
  assert.ok(chunks.length > 1);
  assert.ok(chunks.every((chunk) => chunk.page === 4 && chunk.content.length <= 500));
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
