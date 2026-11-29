import { describe, expect, it } from "vitest";
import html from "../../web/display/index.html?raw";
import headersFile from "../../web/public/_headers?raw";

function directivesOf(policy: string): string[] {
  return policy.split(";").map((d: string) => d.trim());
}

function metaPolicy(): string {
  const meta = html.match(
    /<meta\s+http-equiv="Content-Security-Policy"\s+content="([^"]*)"/i,
  );
  expect(meta).not.toBeNull();
  return meta![1];
}

const directives = () => directivesOf(metaPolicy());

/** The header lines of one `_headers` block, by its path rule (a block runs to the next unindented line after its headers). */
function block(path: string): Record<string, string> {
  const lines = headersFile.split("\n");
  const start = lines.findIndex((l) => l === path);
  expect(start, `${path} in _headers`).toBeGreaterThan(-1);
  const out: Record<string, string> = {};
  for (let i = start + 1; i < lines.length; i++) {
    if (/^\S/.test(lines[i]!) && lines[i] !== "" ) {
      if (!lines[i]!.startsWith("#")) { if (Object.keys(out).length) break; else continue; }
    }
    const m = lines[i]!.match(/^\s+([A-Za-z-]+):\s*(.*)$/);
    if (m) out[m[1]!.toLowerCase()] = m[2]!;
  }
  return out;
}

describe("display page CSP (meta)", () => {
  it("blocks all frames, so no cross-origin iframe can reach window.Homeboard", () => {
    expect(directives()).toContain("frame-src 'none'");
  });

  it("blocks plugins and <base>, so no embedded object or rebased script reaches it either", () => {
    const d = directives();
    expect(d).toContain("object-src 'none'");
    expect(d).toContain("base-uri 'none'");
    expect(d).toContain("form-action 'none'");
  });

  it("allows only the page's own origin for scripts, requests, fonts and workers", () => {
    const d = directives();
    expect(d).toContain("default-src 'self'");
    expect(d).toContain("script-src 'self'"); // no 'unsafe-inline', no 'unsafe-eval'
    expect(d).toContain("connect-src 'self'");
    expect(d).toContain("font-src 'self'");
    expect(d).toContain("worker-src 'self'");
  });

  it("lets images come from the origin, a blob or a data URI, and styles carry inline style attributes (the pages set colours that way)", () => {
    const d = directives();
    expect(d).toContain("img-src 'self' blob: data:");
    expect(d).toContain("style-src 'self' 'unsafe-inline'");
  });

  it("allows no other origin, and no unsafe-eval, anywhere", () => {
    const policy = metaPolicy();
    expect(policy).not.toMatch(/https?:|\*|unsafe-eval/);
    expect(policy).not.toMatch(/script-src[^;]*unsafe-inline/);
  });

  it("puts the policy in the head, before any script", () => {
    const csp = html.indexOf("Content-Security-Policy");
    expect(csp).toBeGreaterThan(-1);
    expect(csp).toBeLessThan(html.indexOf("<script"));
    expect(csp).toBeLessThan(html.indexOf("</head>"));
  });
});

describe("_headers (served by Workers Assets, copied to dist by Vite)", () => {
  const common = {
    "x-frame-options": "DENY",
    "x-content-type-options": "nosniff",
    "referrer-policy": "no-referrer",
  };

  it("sends the same policy as the meta, plus frame-ancestors 'none', for /display/*", () => {
    const sent = block("/display/*");
    expect(sent).toMatchObject(common);
    expect(directivesOf(sent["content-security-policy"]!).sort()).toEqual(
      [...directives(), "frame-ancestors 'none'"].sort(),
    );
  });

  it("lists no bare /app or /display line, which wrangler would drop for having no headers", () => {
    const paths: string[] = headersFile.split("\n").filter((l: string) => /^\//.test(l));
    expect(paths).toEqual(["/app/*", "/display/*"]);
  });

  it("refuses framing of the phone page, with the same three headers", () => {
    const sent = block("/app/*");
    expect(sent).toMatchObject(common);
    expect(sent["content-security-policy"]).toBe("frame-ancestors 'none'");
  });

  it("never names a path in both blocks, so no header is sent twice", () => {
    const paths: string[] = headersFile.split("\n").filter((l: string) => /^\//.test(l));
    expect(new Set(paths).size).toBe(paths.length);
    expect(paths.filter((p: string) => p.startsWith("/app")).every((p: string) => !p.startsWith("/display"))).toBe(true);
  });
});
