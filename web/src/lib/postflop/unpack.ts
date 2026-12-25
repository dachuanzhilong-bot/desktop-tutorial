/**
 * The flop files come packed (`TSPK`, docs/03; REFACTOR_PLAN 6-4): the solver's own code (solver/src/packed.rs), as a small
 * WebAssembly module, gives back the `TSP1` bytes that `decode.ts` reads. The module is part of the app's code and not a
 * file beside it, so it always fits the files that this version of the app reads; `npm run wasm` writes it.
 */
import code from "./unpacker.wasm.json" with { type: "json" }; // (Node wants the attribute: scripts/check-new-data.mjs)

interface Unpacker {
  memory: WebAssembly.Memory;
  flop_buffer(length: number): number;
  flop_unpack(): number;
  flop_length(): number;
}

let unpacker: WebAssembly.Module | undefined;

/** The `TSP1` bytes of an unzipped flop file (0.1 s of work). One that is not packed (data from before 6-4) comes back as it is. */
export function unpackFlop(file: Uint8Array): Uint8Array {
  if (String.fromCharCode(...file.subarray(0, 4)) !== "TSPK") return file;
  unpacker ??= new WebAssembly.Module(Uint8Array.from(atob(code.wasm), (c) => c.charCodeAt(0)));
  // an instance for each file: its memory (up to 15 MB) goes with it
  const { memory, flop_buffer, flop_unpack, flop_length } = new WebAssembly.Instance(unpacker).exports as unknown as Unpacker;
  const to = flop_buffer(file.length);
  new Uint8Array(memory.buffer, to, file.length).set(file);
  const at = flop_unpack();
  if (!at) throw new Error("flop file damaged");
  return new Uint8Array(memory.buffer, at, flop_length()).slice();
}
