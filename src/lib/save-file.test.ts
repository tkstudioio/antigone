import { afterEach, describe, expect, it, vi } from "vitest";
import { saveFile } from "./save-file";

const file = new File(["x"], "receipt.pdf", { type: "application/pdf" });

function browser(input: { touch: boolean; share?: () => Promise<void> }) {
  const click = vi.fn();
  const share = input.share && vi.fn(input.share);
  vi.stubGlobal("window", { matchMedia: () => ({ matches: input.touch }) });
  vi.stubGlobal("navigator", share ? { share, canShare: () => true } : {});
  vi.stubGlobal("document", { createElement: () => ({ click }) });
  return { click, share };
}

const failure = (name: string) => () => Promise.reject(Object.assign(new Error(name), { name }));

afterEach(() => vi.unstubAllGlobals());

describe("saveFile", () => {
  it("opens the share sheet on a phone", async () => {
    const { click, share } = browser({ touch: true, share: async () => {} });
    await saveFile(file);
    expect(share).toHaveBeenCalledWith({ files: [file] });
    expect(click).not.toHaveBeenCalled();
  });

  it("does nothing more when the user closes the sheet", async () => {
    const { click } = browser({ touch: true, share: failure("AbortError") });
    await saveFile(file);
    expect(click).not.toHaveBeenCalled();
  });

  it("downloads on a computer, without sharing, and when sharing is refused", async () => {
    const computer = browser({ touch: false, share: async () => {} });
    await saveFile(file);
    expect(computer.share).not.toHaveBeenCalled();
    expect(computer.click).toHaveBeenCalledOnce();

    for (const share of [undefined, failure("NotAllowedError")]) {
      const { click } = browser({ touch: true, share });
      await saveFile(file);
      expect(click).toHaveBeenCalledOnce();
    }
  });
});
