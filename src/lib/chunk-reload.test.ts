import { claimChunkReload, isChunkLoadError } from "./chunk-reload";

function assert(condition: unknown, label: string): asserts condition {
  if (!condition) throw new Error(label);
}

const chunk = Object.assign(new Error("Loading chunk 123 failed."), { name: "ChunkLoadError" });
assert(isChunkLoadError(chunk), "webpack chunk error");
assert(isChunkLoadError(new Error("Failed to fetch dynamically imported module: x")), "Chrome import error");
assert(isChunkLoadError(new TypeError("Importing a module script failed.")), "Safari import error");
assert(!isChunkLoadError(new Error("x is undefined")), "ordinary bug");
assert(!isChunkLoadError("ChunkLoadError"), "not an Error");

const data = new Map<string, string>();
const storage = () => ({
  getItem: (key: string) => data.get(key) ?? null,
  setItem: (key: string, value: string) => void data.set(key, value),
});
const t0 = 1_800_000_000_000;
assert(!claimChunkReload(new Error("bug"), storage, t0), "never reloads for a bug");
assert(claimChunkReload(chunk, storage, t0), "first chunk error reloads");
assert(!claimChunkReload(chunk, storage, t0 + 5_000), "no loop");
assert(claimChunkReload(chunk, storage, t0 + 3_600_000), "a later release may reload again");
assert(
  !claimChunkReload(chunk, () => {
    throw new Error("blocked");
  }, t0),
  "blocked storage never reloads",
);
assert(
  !claimChunkReload(chunk, () => ({ getItem: () => null, setItem: () => {} }), t0),
  "storage that forgets never reloads",
);

console.log("chunk-reload tests passed");
