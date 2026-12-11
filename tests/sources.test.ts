import { describe, expect, it } from "vitest";
import { parseArxivFeed } from "../src/sources/arxiv.ts";
import { parseFeed } from "../src/sources/rss.ts";
import { hashIdentity } from "../src/util/identity.ts";

describe("rss parsing", () => {
  it("reads RSS 2.0 items", () => {
    const xml = `<?xml version="1.0"?>
<rss version="2.0" xmlns:dc="http://purl.org/dc/elements/1.1/">
  <channel>
    <title>Feed</title>
    <item>
      <title>Hello &amp; World</title>
      <link>https://example.com/post?utm_source=feed</link>
      <description><![CDATA[<p>Some <b>html</b> text</p>]]></description>
      <pubDate>Mon, 01 Jun 2026 10:00:00 GMT</pubDate>
      <dc:creator>A. Author</dc:creator>
    </item>
  </channel>
</rss>`;

    const items = parseFeed(xml, "https://example.com/feed.xml");
    expect(items).toHaveLength(1);
    expect(items[0].title).toBe("Hello & World");
    expect(items[0].url).toBe("https://example.com/post?utm_source=feed");
    expect(items[0].abstract).toBe("Some html text");
    expect(items[0].authors).toEqual(["A. Author"]);
    expect(items[0].source).toBe("rss");
    expect(items[0].published).toBe("2026-06-01T10:00:00.000Z");
    expect(items[0].identity).toBe(hashIdentity("https://example.com/post"));
  });

  it("reads Atom entries", () => {
    const xml = `<?xml version="1.0"?>
<feed xmlns="http://www.w3.org/2005/Atom">
  <entry>
    <title>Atom Paper</title>
    <link rel="alternate" href="https://example.org/a"/>
    <summary>An atom summary</summary>
    <updated>2026-06-02T09:00:00Z</updated>
    <author><name>B. Writer</name></author>
  </entry>
</feed>`;

    const items = parseFeed(xml, "https://example.org/feed.xml");
    expect(items).toHaveLength(1);
    expect(items[0].title).toBe("Atom Paper");
    expect(items[0].url).toBe("https://example.org/a");
    expect(items[0].abstract).toBe("An atom summary");
    expect(items[0].authors).toEqual(["B. Writer"]);
    expect(items[0].published).toBe("2026-06-02T09:00:00.000Z");
  });

  it("falls back to the feed url when an item has no link", () => {
    const xml = `<rss version="2.0"><channel><item><title>No link</title></item></channel></rss>`;
    const items = parseFeed(xml, "https://example.com/feed.xml");
    expect(items[0].url).toBe("https://example.com/feed.xml");
  });
});

describe("arxiv parsing", () => {
  it("reads entries with DOI, authors, and alternate links", () => {
    const xml = `<?xml version="1.0"?>
<feed xmlns="http://www.w3.org/2005/Atom" xmlns:arxiv="http://arxiv.org/schemas/atom">
  <entry>
    <id>http://arxiv.org/abs/2401.01234v2</id>
    <updated>2026-06-01T00:00:00Z</updated>
    <published>2026-05-30T00:00:00Z</published>
    <title>Agent Systems &amp; Tools</title>
    <summary>We study agents.</summary>
    <author><name>Ada</name></author>
    <author><name>Alan</name></author>
    <link href="http://arxiv.org/abs/2401.01234v2" rel="alternate" type="text/html"/>
    <arxiv:doi>10.1000/XYZ</arxiv:doi>
  </entry>
</feed>`;

    const items = parseArxivFeed(xml);
    expect(items).toHaveLength(1);
    expect(items[0].title).toBe("Agent Systems & Tools");
    expect(items[0].abstract).toBe("We study agents.");
    expect(items[0].authors).toEqual(["Ada", "Alan"]);
    expect(items[0].published).toBe("2026-05-30T00:00:00.000Z");
    expect(items[0].identity).toBe("doi:10.1000/xyz");
    expect(items[0].venue).toBe("arXiv");
  });

  it("falls back to the arXiv id when there is no DOI", () => {
    const xml = `<feed xmlns="http://www.w3.org/2005/Atom"><entry>
      <id>http://arxiv.org/abs/2401.01234v2</id>
      <title>No DOI</title><summary>x</summary>
      <link href="http://arxiv.org/abs/2401.01234v2" rel="alternate"/>
    </entry></feed>`;
    expect(parseArxivFeed(xml)[0].identity).toBe("arxiv:2401.01234");
  });
});
