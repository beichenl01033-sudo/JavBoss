/* Shared pure validation for the isolated LTX content script and its tests. */
(() => {
  const PAGE_SIZE = 60;
  const MAX_ITEMS = 100000;
  const key = (value) =>
    String(value || "")
      .trim()
      .toUpperCase()
      .replace(/[-_ ]/g, "");
  // `listed` is the size of the current list: the whole catalogue, or the
  // pending-only list when the status filter is active.
  function validatePage(page, expected, initial, listed = page.total) {
    if (
      !Number.isSafeInteger(page.total) ||
      page.total <= 0 ||
      page.total > MAX_ITEMS ||
      !Number.isSafeInteger(page.confirmed) ||
      !Number.isSafeInteger(page.pending) ||
      page.confirmed < 0 ||
      page.pending < 0 ||
      listed <= 0 ||
      page.pages !== Math.ceil(listed / PAGE_SIZE) ||
      page.confirmed + page.pending !== page.total ||
      page.page !== expected ||
      page.total !== initial.total ||
      page.confirmed !== initial.confirmed ||
      page.pending !== initial.pending ||
      page.pages !== initial.pages
    )
      throw new Error("目录数量或筛选条件已变化，请重新同步；旧缓存保留");
    const expectedCount =
      expected === page.pages ? listed - (expected - 1) * PAGE_SIZE : PAGE_SIZE;
    if (
      page.items.length !== expectedCount ||
      !page.items.every(
        (item) =>
          /^[A-Za-z0-9][A-Za-z0-9 ._-]{0,127}$/.test(item.code) &&
          typeof item.pending === "boolean",
      )
    )
      throw new Error("页面未完整加载或站点结构已变化，旧缓存保留");
  }
  const strip = (items) =>
    items.map((item) => ({ code: item.code, pending: item.pending }));
  function append(items, page) {
    const seen = new Set(items.map((item) => key(item.code)));
    for (const item of page.items) {
      if (!key(item.code) || seen.has(key(item.code)))
        throw new Error("目录出现重复番号，请从头同步；旧缓存保留");
      seen.add(key(item.code));
    }
    return [...items, ...strip(page.items)];
  }
  function complete(snapshot) {
    if (
      snapshot.items.length !== snapshot.total ||
      new Set(snapshot.items.map((item) => key(item.code))).size !==
        snapshot.total ||
      snapshot.items.filter((item) => item.pending).length !==
        snapshot.pending ||
      snapshot.confirmed + snapshot.pending !== snapshot.total
    )
      throw new Error("目录尚未完整同步，旧缓存保留");
    return snapshot;
  }
  const time = (value) =>
    typeof value === "string" && value ? Date.parse(value) : NaN;
  // Newest site ingest time among items (and an optional previous value).
  function latest(items, previous = "") {
    let best = previous && Number.isFinite(time(previous)) ? previous : "";
    for (const item of items)
      if (
        Number.isFinite(time(item.added)) &&
        (!best || time(item.added) > time(best))
      )
        best = new Date(time(item.added)).toISOString();
    return best;
  }
  // Incremental scans rely on "newest ingest first" order; returns whether the
  // page reached entries older than `cutoff` (ms), so later pages are known.
  function reachedCutoff(items, cutoff, previousAdded = Infinity) {
    let last = previousAdded;
    for (const item of items) {
      const added = time(item.added);
      if (!Number.isFinite(added))
        throw new Error(
          "卡片缺少入库时间：请在新站设置中开启“卡片显示入库时间”；旧缓存保留",
        );
      if (added > last)
        throw new Error("页面不是按入库时间从新到旧排序，旧缓存保留");
      last = added;
    }
    return { reached: items.length > 0 && last < cutoff, last };
  }
  // Base cache plus freshly scanned entries; scanned status wins.
  function merge(base, scanned) {
    const index = new Map();
    const items = base.map((item) => {
      const copy = { code: item.code, pending: Boolean(item.pending) };
      index.set(key(item.code), copy);
      return copy;
    });
    let added = 0,
      changed = 0;
    for (const item of scanned) {
      const existing = index.get(key(item.code));
      if (existing) {
        if (existing.pending !== item.pending) changed++;
        existing.pending = item.pending;
        continue;
      }
      const copy = { code: item.code, pending: item.pending };
      index.set(key(item.code), copy);
      items.push(copy);
      added++;
    }
    return { items, added, changed };
  }
  // Rebuild statuses from the complete pending-only list.
  function applyPending(items, pendingCodes) {
    const pending = new Set(pendingCodes.map(key));
    const known = new Set(items.map((item) => key(item.code)));
    if ([...pending].some((code) => !known.has(code)))
      throw new Error("待确认列表里有缓存中没有的番号，请完整同步；旧缓存保留");
    let changed = 0;
    const result = items.map((item) => {
      const value = pending.has(key(item.code));
      if (value !== item.pending) changed++;
      return { code: item.code, pending: value };
    });
    return { items: result, changed };
  }
  const model = {
    PAGE_SIZE,
    MAX_ITEMS,
    key,
    validatePage,
    strip,
    append,
    complete,
    latest,
    reachedCutoff,
    merge,
    applyPending,
  };
  if (typeof module !== "undefined" && module.exports) module.exports = model;
  else globalThis.JavBossLtxCatalog = model;
})();
