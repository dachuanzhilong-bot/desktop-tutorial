import { describe, expect, it, vi } from "vitest";
import { keepData } from "../pwa/keepData";

const storage = (kept: boolean, answer: () => Promise<boolean> = async () => true) => ({ persisted: vi.fn(async () => kept), persist: vi.fn(answer) });

describe("asking the browser not to delete the data of this app when the device runs low on space", () => {
  it("the installed app asks once per start", async () => {
    const s = storage(false);
    expect(await keepData(true, s)).toBe(true);
    expect(s.persist).toHaveBeenCalledTimes(1);
  });

  it("does not ask again for what is kept already", async () => {
    const s = storage(true);
    expect(await keepData(true, s)).toBe(true);
    expect(s.persist).not.toHaveBeenCalled();
  });

  it("does not ask from a browser tab: some browsers would put a question to the user there", async () => {
    const s = storage(false);
    expect(await keepData(false, s)).toBe(false);
    expect(s.persist).not.toHaveBeenCalled();
  });

  it("a browser that has no such request, or refuses it, is no error", async () => {
    expect(await keepData(true, undefined)).toBe(false);
    expect(await keepData(true, {})).toBe(false);
    expect(await keepData(true, storage(false, async () => false))).toBe(false);
    expect(await keepData(true, storage(false, () => Promise.reject(new Error("not allowed"))))).toBe(false);
  });
});
