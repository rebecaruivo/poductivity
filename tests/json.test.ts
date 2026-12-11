import { describe, expect, it } from "vitest";
import { extractJsonArray } from "../src/util/json.ts";

describe("extractJsonArray", () => {
  it("reads a bare array", () => {
    expect(extractJsonArray('[{"identity":"a","score":90,"summary":"x"}]')).toHaveLength(1);
  });

  it("reads fenced json surrounded by prose", () => {
    const text = 'Here you go:\n```json\n[{"a":1}]\n```\nThanks';
    expect(extractJsonArray(text)).toEqual([{ a: 1 }]);
  });

  it("reads wrapped objects", () => {
    expect(extractJsonArray('{"scores":[{"a":1},{"a":2}]}')).toEqual([{ a: 1 }, { a: 2 }]);
  });

  it("handles brackets inside strings", () => {
    expect(extractJsonArray('[{"summary":"uses [brackets] nicely"}]')).toEqual([
      { summary: "uses [brackets] nicely" },
    ]);
  });

  it("throws when no json exists", () => {
    expect(() => extractJsonArray("no json here")).toThrow();
  });
});
