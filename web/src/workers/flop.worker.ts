/// <reference lib="webworker" />
// Downloads, unzips and unpacks one postflop solution file off the main thread. The page reads it (lib/postflop/decode.ts
// `decodeFlop`, a few ms): the bytes are handed over, not copied.
import { unpackFlop } from "../lib/postflop/unpack";
import { gunzip } from "../lib/solution/decode";

self.onmessage = async (e: MessageEvent<{ id: number; url: string }>) => {
  const { id, url } = e.data;
  const scope = self as unknown as Worker;
  try {
    const res = await fetch(url);
    if (!res.ok) throw new Error(`flop ${res.status}`);
    const bytes = unpackFlop(await gunzip(await res.arrayBuffer()));
    scope.postMessage({ id, bytes }, [bytes.buffer]);
  } catch (err) {
    scope.postMessage({ id, error: err instanceof Error ? err.message : String(err) });
  }
};
