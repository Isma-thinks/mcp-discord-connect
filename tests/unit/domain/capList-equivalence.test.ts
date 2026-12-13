import { describe, expect, it } from "vitest";
import { capList, MAX_PAYLOAD_BYTES, utf8Bytes } from "../../../src/domain/output.js";

const ENVELOPE_RESERVE_BYTES = 1024;
const LIMIT = MAX_PAYLOAD_BYTES - ENVELOPE_RESERVE_BYTES;

// The algorithm capList replaced: drop one item at a time from the end until the payload fits.
function legacyKept<T>(items: readonly T[], maxItems: number, render: (kept: readonly T[]) => unknown): T[] {
  const afterItems = items.slice(0, maxItems);
  let size = afterItems.length;
  while (size > 0 && utf8Bytes(JSON.stringify(render(afterItems.slice(0, size)))) > LIMIT) {
    size--;
  }
  return afterItems.slice(0, size);
}

describe("capList keeps the same items as the one-at-a-time algorithm", () => {
  const render = (kept: readonly unknown[]) => ({ count: kept.length, items: kept });

  for (const width of [0, 40, 300, 1200, 2500, 6000]) {
    it(`100 items with text up to ${width} characters (multibyte)`, () => {
      const items = Array.from({ length: 100 }, (_, i) => ({ i, text: "é".repeat((i * 37) % (width + 1)) }));
      const cap = capList(items, { maxItems: 100, itemHint: "item hint", sizeHint: "size hint", render });

      expect(cap.kept).toEqual(legacyKept(items, 100, render));
      if (cap.kept.length === items.length) {
        expect(cap.truncation).toBeNull();
      } else {
        expect(cap.truncation).toEqual({
          reason: "size_cap",
          omitted: items.length - cap.kept.length,
          hint: "size hint",
        });
      }
      expect(utf8Bytes(JSON.stringify(render(cap.kept)))).toBeLessThanOrEqual(LIMIT);
    });
  }

  it("keeps nothing when a single item is over the limit", () => {
    const items = [{ text: "x".repeat(LIMIT + 10) }];
    const cap = capList(items, { itemHint: "i", sizeHint: "s", render: (kept) => ({ items: kept }) });
    expect(cap.kept).toEqual([]);
    expect(cap.truncation).toEqual({ reason: "size_cap", omitted: 1, hint: "s" });
  });
});
