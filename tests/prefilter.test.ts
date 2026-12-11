import { describe, expect, it } from "vitest";
import { prefilter, tokenize } from "../src/scoring/prefilter.ts";

describe("prefilter", () => {
  it("drops stopwords and short tokens", () => {
    expect(tokenize("The use of LLM agents in a study")).toEqual(["use", "llm", "agents"]);
  });

  it("passes when any meaningful token overlaps", () => {
    const result = prefilter(
      { title: "Tool use for LLM agents", abstract: "" },
      "multi-agent planning and tool use",
    );
    expect(result.pass).toBe(true);
    expect(result.matched).toContain("tool");
  });

  it("rejects when nothing overlaps", () => {
    const result = prefilter(
      { title: "Protein folding with diffusion", abstract: "" },
      "database query optimization",
    );
    expect(result.pass).toBe(false);
  });

  it("can require more than one overlap", () => {
    const result = prefilter(
      { title: "LLM agents", abstract: "" },
      "LLM agents with planning",
      2,
    );
    expect(result.pass).toBe(true);
    expect(result.overlap).toBeGreaterThanOrEqual(2);
  });
});
