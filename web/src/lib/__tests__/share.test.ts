/** sharing a position (lib/util/share.ts; REFACTOR_PLAN 5-7, docs/17 G8) */
import { afterEach, describe, expect, it, vi } from "vitest";
import { absoluteUrl, shareFile, shareLink } from "../util/share";
import type { ShareNavigator } from "../util/share";

const DATA = { url: "https://app.example/study/#d=100&p=F-F-R2.5", title: "100bb · CO" };

/** a navigator that records what it was asked to do */
function nav(opts: { share?: "ok" | "abort" | "error"; canShare?: boolean; clipboard?: "ok" | "error" | "none" }) {
  const calls: string[] = [];
  const n: ShareNavigator = {};
  if (opts.share)
    n.share = async (d) => {
      calls.push(`share ${d.url} ${d.title}`);
      if (opts.share === "abort") throw new DOMException("closed", "AbortError");
      if (opts.share === "error") throw new DOMException("not allowed", "NotAllowedError");
    };
  if (opts.canShare !== undefined) n.canShare = () => opts.canShare!;
  if (opts.clipboard !== "none")
    n.clipboard = {
      writeText: async (t) => {
        calls.push(`copy ${t}`);
        if (opts.clipboard === "error") throw new DOMException("denied", "NotAllowedError");
      },
    };
  return { n, calls };
}

describe("shareLink", () => {
  it("a touch screen with a share sheet shares the link and its title", async () => {
    const { n, calls } = nav({ share: "ok" });
    expect(await shareLink(DATA, n, true)).toBe("shared");
    expect(calls).toEqual([`share ${DATA.url} ${DATA.title}`]);
  });

  it("closing the sheet copies nothing", async () => {
    const { n, calls } = nav({ share: "abort" });
    expect(await shareLink(DATA, n, true)).toBe("cancelled");
    expect(calls).toHaveLength(1);
  });

  it("a sheet that fails, or cannot share this, falls back to copying", async () => {
    const a = nav({ share: "error" });
    expect(await shareLink(DATA, a.n, true)).toBe("copied");
    expect(a.calls).toEqual([`share ${DATA.url} ${DATA.title}`, `copy ${DATA.url}`]);
    const b = nav({ share: "ok", canShare: false });
    expect(await shareLink(DATA, b.n, true)).toBe("copied");
    expect(b.calls).toEqual([`copy ${DATA.url}`]);
  });

  it("without a touch screen the link is copied, even where a sheet exists", async () => {
    const { n, calls } = nav({ share: "ok" });
    expect(await shareLink(DATA, n, false)).toBe("copied");
    expect(calls).toEqual([`copy ${DATA.url}`]);
  });

  it("no clipboard, or a denied one, is a failure (the screen then shows the link)", async () => {
    expect(await shareLink(DATA, nav({ clipboard: "none" }).n, false)).toBe("failed");
    expect(await shareLink(DATA, nav({ clipboard: "error" }).n, false)).toBe("failed");
    expect(await shareLink(DATA, nav({ share: "abort", clipboard: "none" }).n, true)).toBe("cancelled");
  });
});

describe("absoluteUrl", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.resetModules();
  });

  it("the full address of an app path, with the hash", () => {
    expect(absoluteUrl("/study/#d=100&p=F-F-R2.5", "https://app.example")).toBe("https://app.example/study/#d=100&p=F-F-R2.5");
    expect(absoluteUrl("/study/postflop/#s=srp-btn-bb&p=x", "http://localhost:3100")).toBe("http://localhost:3100/study/postflop/#s=srp-btn-bb&p=x");
  });

  it("includes the base path of a project site", async () => {
    vi.resetModules();
    vi.stubEnv("NEXT_PUBLIC_BASE_PATH", "/desktop-tutorial");
    const { absoluteUrl: under } = await import("../util/share");
    expect(under("/study/#d=40&p=F", "https://owner.github.io")).toBe("https://owner.github.io/desktop-tutorial/study/#d=40&p=F");
  });
});

describe("shareFile (the chart picture, docs/17 G20)", () => {
  const file = new File([new Uint8Array([137, 80, 78, 71])], "chart.png", { type: "image/png" });
  const filesNav = (share: "ok" | "abort" | "error", canShare: boolean | undefined) => {
    const calls: string[] = [];
    const n: ShareNavigator = {
      share: async (d) => {
        calls.push(`share ${d.files?.map((f) => f.name).join(",")} ${d.title}`);
        if (share === "abort") throw new DOMException("closed", "AbortError");
        if (share === "error") throw new DOMException("not allowed", "NotAllowedError");
      },
    };
    if (canShare !== undefined) n.canShare = () => canShare;
    return { n, calls };
  };

  it("a touch screen that can share files shares the picture", async () => {
    const { n, calls } = filesNav("ok", true);
    expect(await shareFile(file, "BB", n, true)).toBe("shared");
    expect(calls).toEqual(["share chart.png BB"]);
  });

  it("closing the sheet does nothing more", async () => {
    const { n } = filesNav("abort", true);
    expect(await shareFile(file, "BB", n, true)).toBe("cancelled");
  });

  it("downloads when the sheet fails, when files cannot be shared, when the browser cannot tell, or on a desktop", async () => {
    expect(await shareFile(file, "BB", filesNav("error", true).n, true)).toBe("download");
    const no = filesNav("ok", false);
    expect(await shareFile(file, "BB", no.n, true)).toBe("download");
    expect(no.calls).toEqual([]);
    const unknown = filesNav("ok", undefined);
    expect(await shareFile(file, "BB", unknown.n, true)).toBe("download");
    expect(unknown.calls).toEqual([]);
    const desk = filesNav("ok", true);
    expect(await shareFile(file, "BB", desk.n, false)).toBe("download");
    expect(desk.calls).toEqual([]);
    expect(await shareFile(file, "BB", {}, true)).toBe("download");
  });
});
