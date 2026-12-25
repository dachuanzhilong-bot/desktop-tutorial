import { gzipSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { gunzip } from "../solution/decode";

const buffer = (b: Uint8Array) => b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer;
const text = new TextEncoder().encode("AA,KK");

describe("the bytes of a file", () => {
  it("unzipped, or as they are where the host has unzipped them", async () => {
    expect(await gunzip(buffer(gzipSync(text)))).toEqual(text);
    expect(await gunzip(buffer(text))).toEqual(text);
  });

  it("are handed over in a task of its own, never in the middle of what the browser is doing", async () => {
    const order: string[] = [];
    void gunzip(buffer(text)).then(() => order.push("the file"));
    // everything that waits for the end of a listener of an event runs now
    for (let i = 0; i < 50; i++) await Promise.resolve();
    order.push("the end of the event");
    await new Promise((r) => setTimeout(r, 20));
    expect(order).toEqual(["the end of the event", "the file"]);
  });
});
