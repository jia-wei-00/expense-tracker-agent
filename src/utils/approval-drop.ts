/**
 * `list` split by the positions the user dropped: the entries to run and the
 * dropped ones, each in stored order.
 */
export function splitDropped<T>(
  list: readonly T[],
  dropped: readonly number[],
) {
  const positions = new Set(dropped);
  return {
    kept: list.filter((_, index) => !positions.has(index)),
    skipped: list.filter((_, index) => positions.has(index)),
  };
}

/**
 * `ids` split by the positions the user dropped. A dropped position drops its
 * id, so every copy of a duplicated id is skipped. `skipped` holds each
 * dropped id once, in stored order.
 */
export function splitDroppedIds(
  ids: readonly number[],
  dropped: readonly number[],
) {
  const droppedIds = new Set(splitDropped(ids, dropped).skipped);
  return {
    kept: ids.filter((id) => !droppedIds.has(id)),
    skipped: [...new Set(ids.filter((id) => droppedIds.has(id)))],
  };
}
