import { describe, expect, it } from "vitest";
import {
  arxivIdentity,
  hashIdentity,
  identityFor,
  normalizeTitle,
  normalizeUrl,
} from "../src/util/identity.ts";

describe("identity", () => {
  it("prefers DOI over URL", () => {
    expect(
      identityFor({
        title: "A paper",
        url: "https://arxiv.org/abs/2401.01234v2",
        doi: "https://doi.org/10.1000/ABC",
      }),
    ).toBe("doi:10.1000/abc");
  });

  it("normalizes arXiv ids without versions", () => {
    expect(arxivIdentity("http://arxiv.org/abs/2401.01234v3")).toBe("arxiv:2401.01234");
    expect(arxivIdentity("https://arxiv.org/pdf/2401.01234v1.pdf")).toBe("arxiv:2401.01234");
    expect(arxivIdentity("https://arxiv.org/abs/hep-th/9901001v2")).toBe("arxiv:hep-th/9901001");
  });

  it("strips tracking parameters and normalizes hosts", () => {
    expect(
      normalizeUrl("https://Example.com/Path/?utm_source=x&b=2&a=1#frag"),
    ).toBe("https://example.com/Path?a=1&b=2");
  });

  it("falls back to a stable title hash", () => {
    const a = identityFor({ title: "Some Great Paper!", url: "" });
    const b = identityFor({ title: "some great paper", url: "" });
    expect(a).toBe(b);
    expect(a).toBe(hashIdentity("title:" + normalizeTitle("Some Great Paper!")));
  });

  it("hashes urls when no DOI or arXiv id is available", () => {
    expect(identityFor({ title: "x", url: "https://example.com/a?utm_campaign=q" })).toBe(
      hashIdentity("https://example.com/a"),
    );
  });
});
