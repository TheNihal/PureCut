import { describe, expect, it } from "vitest";
import {
  clearImageUtilityHistory,
  createHistoryStack,
  ImageStateSnapshot,
  pushImageUtilityHistory,
  redoImageUtilityHistory,
  undoImageUtilityHistory,
} from "./undoHistory";

interface Item {
  id: string;
  previewUrl: string;
}

interface State {
  zoom: number;
  items: Item[];
}

describe("image utility memory-safe undo/redo history", () => {
  it("does not retain items/blob references on config-only edits", () => {
    let stack = createHistoryStack<ImageStateSnapshot<State, Item>>();
    const items: Item[] = [{ id: "1", previewUrl: "blob:one" }];

    for (let z = 1; z <= 10; z += 1) {
      const res = pushImageUtilityHistory(stack, { zoom: z, items }, items);
      stack = res.stack;
      expect(res.evictedUrls).toEqual([]);
    }

    expect(stack.past.length).toBe(10);
    expect(stack.past.every((snap) => snap.items === undefined)).toBe(true);

    const undone = undoImageUtilityHistory(stack, { zoom: 11, items });
    expect(undone.value?.zoom).toBe(10);
    expect(undone.value?.items).toBe(items);
  });

  it("preserves removed items for undo and evicts old blob URLs beyond cap", () => {
    let stack = createHistoryStack<ImageStateSnapshot<State, Item>>();
    const a: Item = { id: "a", previewUrl: "blob:a" };
    const b: Item = { id: "b", previewUrl: "blob:b" };
    const c: Item = { id: "c", previewUrl: "blob:c" };

    // Remove a -> [b, c]
    let r = pushImageUtilityHistory(stack, { zoom: 1, items: [a, b, c] }, [b, c], {
      includeItems: true,
      maxItemSnapshots: 1,
    });
    stack = r.stack;
    expect(r.evictedUrls).toEqual([]);

    // Remove b -> [c]; snapshot containing blob:a is evicted so blob:a must be revoked!
    r = pushImageUtilityHistory(stack, { zoom: 1, items: [b, c] }, [c], {
      includeItems: true,
      maxItemSnapshots: 1,
    });
    stack = r.stack;
    expect(r.evictedUrls).toEqual(["blob:a"]);

    // Undo restores [b, c], redo goes back to [c]
    const u = undoImageUtilityHistory(stack, { zoom: 1, items: [c] }, 1);
    expect(u.value?.items).toEqual([b, c]);
    const re = redoImageUtilityHistory(u.stack, u.value!, 1);
    expect(re.value?.items).toEqual([c]);
  });

  it("evicts unreferenced blob URLs when future is discarded or cleared", () => {
    let stack = createHistoryStack<ImageStateSnapshot<State, Item>>();
    const a: Item = { id: "a", previewUrl: "blob:a" };

    // Record removal of a -> [] (past holds [a])
    stack = pushImageUtilityHistory(stack, { zoom: 1, items: [a] }, [], {
      includeItems: true,
    }).stack;

    // Clear history while current is [] -> blob:a is evicted
    const cleared = clearImageUtilityHistory(stack, []);
    expect(cleared.evictedUrls).toEqual(["blob:a"]);

    // Now test future holding [a] being discarded by a new config edit
    let stack2 = createHistoryStack<ImageStateSnapshot<State, Item>>();
    stack2 = pushImageUtilityHistory(stack2, { zoom: 1, items: [] }, [a], {
      includeItems: true,
    }).stack;
    const undone = undoImageUtilityHistory(stack2, { zoom: 1, items: [a] });
    expect(undone.value?.items).toEqual([]);
    const discarded = pushImageUtilityHistory(undone.stack, { zoom: 2, items: [] }, []);
    expect(discarded.evictedUrls).toEqual(["blob:a"]);
  });
});
