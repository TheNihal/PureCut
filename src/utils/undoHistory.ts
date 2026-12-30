export interface HistoryStack<T> {
  past: T[];
  future: T[];
}

export function createHistoryStack<T>(): HistoryStack<T> {
  return { past: [], future: [] };
}

export function pushHistory<T>(
  stack: HistoryStack<T>,
  previousSnapshot: T,
  maxDepth = 50,
): HistoryStack<T> {
  const nextPast =
    stack.past.length >= maxDepth
      ? [...stack.past.slice(stack.past.length - maxDepth + 1), previousSnapshot]
      : [...stack.past, previousSnapshot];
  return { past: nextPast, future: [] };
}

export function undoHistory<T>(
  stack: HistoryStack<T>,
  currentSnapshot: T,
): { stack: HistoryStack<T>; value: T | null } {
  if (stack.past.length === 0) {
    return { stack, value: null };
  }
  const previous = stack.past[stack.past.length - 1];
  return {
    stack: {
      past: stack.past.slice(0, -1),
      future: [currentSnapshot, ...stack.future],
    },
    value: previous,
  };
}

export function redoHistory<T>(
  stack: HistoryStack<T>,
  currentSnapshot: T,
): { stack: HistoryStack<T>; value: T | null } {
  if (stack.future.length === 0) {
    return { stack, value: null };
  }
  const next = stack.future[0];
  return {
    stack: {
      past: [...stack.past, currentSnapshot],
      future: stack.future.slice(1),
    },
    value: next,
  };
}

export interface ImageItemLike {
  id: string;
  previewUrl: string;
}

export interface ImageStateSnapshot<TState extends { items: TItem[] }, TItem extends ImageItemLike> {
  config: Omit<TState, "items">;
  /** Present ONLY when the recorded operation mutated `items` (remove/clear). */
  items?: TItem[];
}

export interface ImageHistoryResult<TState extends { items: TItem[] }, TItem extends ImageItemLike> {
  stack: HistoryStack<ImageStateSnapshot<TState, TItem>>;
  evictedUrls: string[];
}

function splitState<TState extends { items: TItem[] }, TItem extends ImageItemLike>(
  state: TState,
): { config: Omit<TState, "items">; items: TItem[] } {
  const { items, ...config } = state;
  return { config, items: items as TItem[] };
}

function collectReferencedBlobUrls<TState extends { items: TItem[] }, TItem extends ImageItemLike>(
  currentItems: readonly TItem[],
  stack: HistoryStack<ImageStateSnapshot<TState, TItem>>,
): Set<string> {
  const urls = new Set<string>();
  const add = (items?: readonly TItem[]) => {
    if (!items) return;
    for (const item of items) {
      if (item.previewUrl.startsWith("blob:")) urls.add(item.previewUrl);
    }
  };
  add(currentItems);
  for (const snap of stack.past) add(snap.items);
  for (const snap of stack.future) add(snap.items);
  return urls;
}

function pruneItemSnapshots<TState extends { items: TItem[] }, TItem extends ImageItemLike>(
  entries: ImageStateSnapshot<TState, TItem>[],
  maxItemSnapshots: number,
  fromEnd: boolean,
): ImageStateSnapshot<TState, TItem>[] {
  let kept = 0;
  const out = entries.slice();
  if (fromEnd) {
    for (let i = out.length - 1; i >= 0; i -= 1) {
      if (out[i].items) {
        if (kept >= maxItemSnapshots) {
          out[i] = { config: out[i].config };
        } else {
          kept += 1;
        }
      }
    }
  } else {
    for (let i = 0; i < out.length; i += 1) {
      if (out[i].items) {
        if (kept >= maxItemSnapshots) {
          out[i] = { config: out[i].config };
        } else {
          kept += 1;
        }
      }
    }
  }
  return out;
}

function computeEvictedUrls<TState extends { items: TItem[] }, TItem extends ImageItemLike>(
  oldStack: HistoryStack<ImageStateSnapshot<TState, TItem>>,
  newStack: HistoryStack<ImageStateSnapshot<TState, TItem>>,
  currentItems: readonly TItem[],
): string[] {
  const before = collectReferencedBlobUrls([], oldStack);
  if (before.size === 0) return [];
  const after = collectReferencedBlobUrls(currentItems, newStack);
  const evicted: string[] = [];
  for (const url of before) {
    if (!after.has(url)) evicted.push(url);
  }
  return evicted;
}

/**
 * Records an Image Utility undo snapshot without duplicating `items` (and their
 * underlying `File` objects + blob preview URLs) on config-only edits.
 * Strictly caps item-bearing snapshots and reports evicted blob URLs so callers
 * can immediately call `URL.revokeObjectURL`.
 */
export function pushImageUtilityHistory<
  TState extends { items: TItem[] },
  TItem extends ImageItemLike,
>(
  stack: HistoryStack<ImageStateSnapshot<TState, TItem>>,
  previousState: TState,
  nextItems: readonly TItem[],
  options: { includeItems?: boolean; maxDepth?: number; maxItemSnapshots?: number } = {},
): ImageHistoryResult<TState, TItem> {
  const { includeItems = false, maxDepth = 40, maxItemSnapshots = 2 } = options;
  const { config, items } = splitState<TState, TItem>(previousState);
  const entry: ImageStateSnapshot<TState, TItem> = includeItems
    ? { config, items }
    : { config };

  let nextPast =
    stack.past.length >= maxDepth
      ? [...stack.past.slice(stack.past.length - maxDepth + 1), entry]
      : [...stack.past, entry];
  nextPast = pruneItemSnapshots(nextPast, maxItemSnapshots, true);

  const nextStack: HistoryStack<ImageStateSnapshot<TState, TItem>> = {
    past: nextPast,
    future: [],
  };
  return {
    stack: nextStack,
    evictedUrls: computeEvictedUrls(stack, nextStack, nextItems),
  };
}

export function undoImageUtilityHistory<
  TState extends { items: TItem[] },
  TItem extends ImageItemLike,
>(
  stack: HistoryStack<ImageStateSnapshot<TState, TItem>>,
  currentState: TState,
  maxItemSnapshots = 2,
): {
  stack: HistoryStack<ImageStateSnapshot<TState, TItem>>;
  value: TState | null;
  evictedUrls: string[];
} {
  if (stack.past.length === 0) {
    return { stack, value: null, evictedUrls: [] };
  }
  const previous = stack.past[stack.past.length - 1];
  const { config: curConfig, items: curItems } = splitState<TState, TItem>(currentState);
  const nextValue = {
    ...previous.config,
    items: previous.items ?? curItems,
  } as TState;
  const futureEntry: ImageStateSnapshot<TState, TItem> = previous.items
    ? { config: curConfig, items: curItems }
    : { config: curConfig };
  const nextFuture = pruneItemSnapshots(
    [futureEntry, ...stack.future],
    maxItemSnapshots,
    false,
  );
  const nextStack: HistoryStack<ImageStateSnapshot<TState, TItem>> = {
    past: stack.past.slice(0, -1),
    future: nextFuture,
  };
  return {
    stack: nextStack,
    value: nextValue,
    evictedUrls: computeEvictedUrls(stack, nextStack, nextValue.items),
  };
}

export function redoImageUtilityHistory<
  TState extends { items: TItem[] },
  TItem extends ImageItemLike,
>(
  stack: HistoryStack<ImageStateSnapshot<TState, TItem>>,
  currentState: TState,
  maxItemSnapshots = 2,
): {
  stack: HistoryStack<ImageStateSnapshot<TState, TItem>>;
  value: TState | null;
  evictedUrls: string[];
} {
  if (stack.future.length === 0) {
    return { stack, value: null, evictedUrls: [] };
  }
  const next = stack.future[0];
  const { config: curConfig, items: curItems } = splitState<TState, TItem>(currentState);
  const nextValue = {
    ...next.config,
    items: next.items ?? curItems,
  } as TState;
  const pastEntry: ImageStateSnapshot<TState, TItem> = next.items
    ? { config: curConfig, items: curItems }
    : { config: curConfig };
  const nextPast = pruneItemSnapshots(
    [...stack.past, pastEntry],
    maxItemSnapshots,
    true,
  );
  const nextStack: HistoryStack<ImageStateSnapshot<TState, TItem>> = {
    past: nextPast,
    future: stack.future.slice(1),
  };
  return {
    stack: nextStack,
    value: nextValue,
    evictedUrls: computeEvictedUrls(stack, nextStack, nextValue.items),
  };
}

export function clearImageUtilityHistory<
  TState extends { items: TItem[] },
  TItem extends ImageItemLike,
>(
  stack: HistoryStack<ImageStateSnapshot<TState, TItem>>,
  currentItems: readonly TItem[],
): ImageHistoryResult<TState, TItem> {
  const nextStack = createHistoryStack<ImageStateSnapshot<TState, TItem>>();
  return {
    stack: nextStack,
    evictedUrls: computeEvictedUrls(stack, nextStack, currentItems),
  };
}

export function revokeBlobUrls(urls: readonly string[]): void {
  for (const url of urls) {
    if (url.startsWith("blob:")) {
      URL.revokeObjectURL(url);
    }
  }
}
