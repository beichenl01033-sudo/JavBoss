const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const model = require("../content/ltx-catalog-model.js");
const source = fs.readFileSync(
  path.join(__dirname, "../content/ltx-catalog.js"),
  "utf8",
);

const HOUR = 60 * 60 * 1000;
const NOW = Date.parse("2026-12-12T00:00:00Z");
// OLD-0 is the newest old entry; NEW-k entries are k hours newer than it.
const old = (n) =>
  Array.from({ length: n }, (_, i) => ({
    code: `OLD-${i}`,
    pending: i % 50 === 0,
    added: new Date(NOW - i * HOUR).toISOString(),
  }));
const fresh = (from, to) =>
  Array.from({ length: to - from + 1 }, (_, i) => ({
    code: `NEW-${from + i}`,
    pending: (from + i) % 10 === 0,
    added: new Date(NOW + (from + i) * HOUR).toISOString(),
  }));
const cached = (items, extra = {}) => ({
  complete: true,
  total: items.length,
  confirmed: items.filter((item) => !item.pending).length,
  pending: items.filter((item) => item.pending).length,
  full_synced_at: new Date().toISOString(),
  latest_added_at: model.latest(items),
  items: model.strip(items),
  ...extra,
});

// A local DOM/control fixture: no website requests, browser installation or real
// library writes. The same isolated script drives normal site controls.
function harness({
  items = old(65),
  server = null,
  saved = null,
  failCommit = false,
  pauseAt = 0,
  search = "",
  collision = false,
  showAdded = true,
  sort: initialSort = "score",
  onVisit = () => {},
  throttled = false,
  workerSleep = !throttled,
} = {}) {
  const state = {
    items: items.map((item, i) => ({ ...item, score: (i * 7919) % 1009 })),
    current: 1,
    opened: false,
    mode: "瀑布流",
    sort: initialSort,
    menuOpen: false,
    list: "all",
    loading: false,
  };
  // Simulates a background window: each timer fires 40 s late and the page
  // finishes loading during that sleep.
  let skew = 0;
  const FakeDate = class extends Date {
    static now() {
      return Date.now() + skew;
    }
  };
  let checkpoint = saved,
    catalog = server && structuredClone(server),
    panel;
  const commits = [],
    visited = [],
    actions = [],
    sleeps = [];
  const nodes = [];
  const node = (tag = "button", label = "") => ({
    tagName: tag.toUpperCase(),
    textContent: label,
    children: [],
    listeners: {},
    disabled: false,
    attrs: {},
    value: "",
    setAttribute(k, v) {
      this.attrs[k] = v;
    },
    getAttribute(k) {
      return this.attrs[k] ?? null;
    },
    append(...children) {
      this.children.push(...children);
    },
    appendChild(child) {
      this.children.push(child);
    },
    contains(child) {
      return this.children.some((c) => c === child || c.contains(child));
    },
    addEventListener(type, cb) {
      this.listeners[type] = cb;
    },
    dispatchEvent() {},
    click() {
      return this.listeners.click?.();
    },
    closest() {
      return form;
    },
  });
  const control = (label, attrs, onClick) => ({
    textContent: label,
    getAttribute: (k) => attrs()[k] ?? null,
    click: onClick,
    get title() {
      return attrs().title;
    },
  });
  const settings = control(
    "",
    () => ({ "aria-expanded": String(state.opened) }),
    () => (state.opened = !state.opened),
  );
  // Like the site, the settings-panel buttons keep their initial aria-pressed
  // while the panel stays closed.
  const modes = ["瀑布流", "分页"].map((label) =>
    control(
      label,
      () => ({ "aria-pressed": String(label === "瀑布流") }),
      () => (state.mode = label),
    ),
  );
  const sortLabel = () =>
    state.sort === "added-desc"
      ? "按入库时间（新→旧），再点反序"
      : state.sort === "added-asc"
        ? "按入库时间（旧→新），再点反序"
        : "排序";
  const scorePill = control(
    "评分",
    () => ({
      title: "综合评分",
      "aria-pressed": String(state.sort === "score"),
    }),
    () => {
      state.sort = "score";
      state.current = 1;
    },
  );
  const trigger = control(
    "排序",
    () => ({
      "aria-label": sortLabel(),
      "aria-expanded": String(state.menuOpen),
    }),
    () => (state.menuOpen = !state.menuOpen),
  );
  const ingestItem = control(
    "入库",
    () => ({
      "aria-label": state.sort.startsWith("added") ? sortLabel() : "按入库时间",
    }),
    () => {
      state.sort = state.sort === "added-desc" ? "added-asc" : "added-desc";
      state.current = 1;
      state.menuOpen = false;
    },
  );
  const segments = {
    全部作品: "all",
    "Jasna 汇总表已收录，信息与链接已核对": "confirmed",
    "未收录于 Jasna 汇总表，信息或链接待确认": "pending",
  };
  const count = (list) =>
    list === "all"
      ? state.items.length
      : state.items.filter((item) => item.pending === (list === "pending"))
          .length;
  const segment = (title) =>
    control(
      `${count(segments[title])}`,
      () => ({ title, "aria-pressed": String(state.list === segments[title]) }),
      () => {
        state.list = segments[title];
        state.current = 1;
      },
    );
  const rows = () => {
    const time = (item) => Date.parse(item.added);
    const listed = state.items.filter(
      (item) =>
        state.list === "all" || item.pending === (state.list === "pending"),
    );
    if (state.sort === "added-desc") listed.sort((a, b) => time(b) - time(a));
    else if (state.sort === "added-asc")
      listed.sort((a, b) => time(a) - time(b));
    else listed.sort((a, b) => a.score - b.score);
    return listed;
  };
  const pages = () => Math.max(1, Math.ceil(rows().length / 60));
  const input = node("input");
  const form = {
    requestSubmit() {
      state.current = Number(input.value);
      state.loading = throttled;
      visited.push(state.current);
      onVisit(state.current, state);
    },
  };
  const document = {
    body: {
      appendChild(el) {
        panel = el;
      },
    },
    createElement(tag) {
      const el = node(tag);
      nodes.push(el);
      return el;
    },
    querySelector(selector) {
      if (selector === 'input[aria-label="搜索作品"]') return { value: "" };
      if (selector === 'button[aria-label="设置"]') return settings;
      const title = selector.match(/^button\[title="(.+)"\]$/)?.[1];
      if (title && segments[title]) return segment(title);
      if (
        selector === 'button[aria-haspopup="menu"][aria-controls^="sort-menu"]'
      )
        return trigger;
      if (
        selector === 'button.opt[aria-pressed="true"]' ||
        selector === 'button.opt[title="综合评分"]'
      )
        return selector.includes("pressed") && state.sort !== "score"
          ? null
          : scorePill;
      if (selector === 'nav.main-pager input[aria-label="跳转到页码"]')
        return input;
      if (selector === "nav.main-pager")
        return state.mode === "分页"
          ? {
              querySelector(s) {
                if (s.startsWith("input"))
                  return { ...input, disabled: state.loading };
                if (s === ".pager-summary")
                  return { textContent: `第 ${state.current} / ${pages()} 页` };
                return null;
              },
            }
          : null;
      return null;
    },
    querySelectorAll(selector) {
      if (selector === "button")
        return [
          settings,
          ...(state.opened ? modes : []),
          ...nodes.filter((el) => el.tagName === "BUTTON"),
        ];
      if (selector === '[role="menuitemradio"]')
        return state.menuOpen ? [ingestItem] : [];
      if (selector === "article.card[data-code]") {
        const listed = rows();
        return listed
          .slice((state.current - 1) * 60, state.current * 60)
          .map((item, i) => {
            const code =
              collision && state.current === 2 && i === 1
                ? listed[0].code
                : item.code;
            return {
              getAttribute: () => code,
              querySelector(s) {
                if (s.startsWith(".badge")) return item.pending ? {} : null;
                if (s === "time.added" && showAdded)
                  return { getAttribute: () => item.added };
                return null;
              },
            };
          });
      }
      return [];
    },
  };
  const chrome = {
    runtime: {
      async sendMessage(message) {
        if (message.action === "sleep") {
          sleeps.push(message.ms);
          if (!workerSleep) throw new Error("worker unavailable");
          await new Promise(setImmediate);
          return { ok: true };
        }
        actions.push(message.action);
        if (message.action === "load")
          return {
            ok: true,
            checkpoint: checkpoint ? structuredClone(checkpoint) : null,
          };
        if (message.action === "clear") {
          checkpoint = null;
          return { ok: true };
        }
        if (message.action === "status" || message.action === "catalog") {
          const value = catalog
            ? structuredClone(catalog)
            : { complete: false, items: [] };
          if (message.action === "status") delete value.items;
          return { ok: true, catalog: value };
        }
        if (message.action === "checkpoint") {
          checkpoint = structuredClone(message.payload);
          if (pauseAt === checkpoint.page)
            nodes.find((el) => el.textContent === "暂停").click();
          return { ok: true };
        }
        if (message.action === "commit") {
          if (failCommit)
            return { ok: false, error: "test connection failure" };
          const payload = structuredClone(message.payload);
          commits.push(payload);
          const incremental = payload.mode === "incremental";
          catalog = {
            complete: true,
            total: payload.total,
            confirmed: payload.confirmed,
            pending: payload.pending,
            latest_added_at: payload.latestAddedAt || "",
            full_synced_at: incremental
              ? catalog.full_synced_at
              : new Date().toISOString(),
            items: payload.items,
          };
          if (!incremental) checkpoint = null;
          return {
            ok: true,
            total: payload.total,
            fullSyncedAt: catalog.full_synced_at,
          };
        }
        throw Error(message.action);
      },
    },
  };
  const window = {};
  window.top = window;
  vm.runInNewContext(source, {
    window,
    location: { origin: "https://ltxlib.dpdns.org", search },
    document,
    chrome,
    JavBossLtxCatalog: model,
    Event: class {},
    setTimeout: (callback) =>
      setImmediate(() => {
        if (throttled) {
          skew += 40000;
          state.loading = false;
        }
        callback();
      }),
    Date: throttled ? FakeDate : Date,
  });
  const press = (label) => nodes.find((el) => el.textContent === label).click();
  return {
    run: (restart = false) => press(restart ? "从头完整同步" : "完整同步"),
    quick: () => press("快速更新"),
    open: async () => {
      panel.children[0].open = true;
      panel.children[0].listeners.toggle();
      for (let i = 0; i < 5; i++) await new Promise(setImmediate);
    },
    get checkpoint() {
      return checkpoint;
    },
    get catalog() {
      return catalog;
    },
    state,
    commits,
    actions,
    sleeps,
    visited,
    status: () => nodes.find((el) => el.tagName === "P").textContent,
    panel: () => panel,
  };
}

test("full sync reads all pages, records the newest ingest time and restores waterfall mode", async () => {
  const h = harness();
  await h.run();
  assert.equal(h.commits.length, 1);
  assert.equal(h.commits[0].items.length, 65);
  assert.equal(h.commits[0].pending, 2);
  assert.equal(h.commits[0].mode, "full");
  assert.equal(h.commits[0].latestAddedAt, new Date(NOW).toISOString());
  assert.deepEqual(Object.keys(h.commits[0].items[0]), ["code", "pending"]);
  assert.equal(h.state.mode, "瀑布流");
  assert.equal(h.state.sort, "score");
  assert.match(h.status(), /同步成功.*快速更新/);
  assert.equal(h.checkpoint, null);
});
test("pause retains progress, and resume revalidates previously read pages before committing", async () => {
  const first = harness({ pauseAt: 1 });
  await first.run();
  assert.equal(first.commits.length, 0);
  assert.equal(first.checkpoint.page, 1);
  assert.match(first.status(), /暂停/);
  const resumed = harness({ saved: first.checkpoint });
  await resumed.run();
  assert.equal(resumed.commits.length, 1);
  assert.equal(resumed.commits[0].items.length, 65);
  const changed = structuredClone(first.checkpoint);
  changed.items[0].code = "CHANGED-001";
  const rejected = harness({ saved: changed });
  await rejected.run();
  assert.equal(rejected.commits.length, 0);
  assert.match(rejected.status(), /目录内容已变化/);
});
test("failures, duplicate codes and filtered pages never commit a partial catalogue", async () => {
  const failed = harness({ failCommit: true });
  await failed.run();
  assert.equal(failed.commits.length, 0);
  assert.equal(failed.checkpoint.items.length, 65);
  assert.match(failed.status(), /connection failure/);
  const duplicate = harness({ collision: true });
  await duplicate.run();
  assert.equal(duplicate.commits.length, 0);
  assert.match(duplicate.status(), /重复番号/);
  const filtered = harness({ search: "?actor=test" });
  await filtered.run();
  assert.equal(filtered.actions.length, 0);
  assert.match(filtered.status(), /清空/);
});
test("full sync without card ingest times still commits but explains quick update is unavailable", async () => {
  const h = harness({ showAdded: false });
  await h.run();
  assert.equal(h.commits.length, 1);
  assert.equal(h.commits[0].latestAddedAt, "");
  assert.match(h.status(), /卡片显示入库时间/);
});

test("quick update reads only new pages by ingest time, merges them and restores the visitor's sort", async () => {
  const base = old(200);
  const h = harness({
    items: [...fresh(1, 70), ...base],
    server: cached(base),
  });
  await h.quick();
  assert.equal(h.commits.length, 1, h.status());
  const commit = h.commits[0];
  assert.equal(commit.mode, "incremental");
  assert.equal(commit.items.length, 270);
  assert.equal(commit.pending, 11);
  assert.equal(commit.latestAddedAt, new Date(NOW + 70 * HOUR).toISOString());
  assert.deepEqual(h.visited, [2]);
  assert.equal(h.actions.includes("load"), false);
  assert.match(h.status(), /读取 2 页，新增 70 条，状态变化 0 条；共 270 条/);
  assert.equal(h.state.sort, "score");
  assert.equal(h.state.mode, "瀑布流");
  assert.equal(h.state.list, "all");
});
test("quick update flips an oldest-first ingest sort and restores it afterwards", async () => {
  const base = old(200);
  const h = harness({
    items: [...fresh(1, 5), ...base],
    server: cached(base),
    sort: "added-asc",
  });
  await h.quick();
  assert.equal(h.commits[0].items.length, 205, h.status());
  assert.deepEqual(h.visited, []);
  assert.equal(h.state.sort, "added-asc");
});
test("quick update rescans the pending list when statuses changed outside the new window", async () => {
  const base = old(200);
  const site = [...fresh(1, 70), ...base.map((item) => ({ ...item }))];
  site.find((item) => item.code === "OLD-150").pending = false;
  const h = harness({ items: site, server: cached(base) });
  await h.quick();
  assert.equal(h.commits.length, 1, h.status());
  const commit = h.commits[0];
  assert.equal(commit.pending, 10);
  assert.equal(
    commit.items.find((item) => item.code === "OLD-150").pending,
    false,
  );
  assert.match(h.status(), /状态变化 1 条/);
  assert.equal(h.state.list, "all");
  assert.equal(h.state.sort, "score");
});
test("quick update keeps the old cache when entries were removed or ingest times are hidden", async () => {
  const base = old(200);
  const removed = harness({
    items: [...fresh(1, 3), ...base.filter((item) => item.code !== "OLD-120")],
    server: cached(base),
  });
  await removed.quick();
  assert.equal(removed.commits.length, 0);
  assert.match(removed.status(), /少了 1 部.*完整同步/);
  assert.equal(removed.state.sort, "score");
  assert.equal(removed.state.mode, "瀑布流");
  const hidden = harness({
    items: base,
    server: cached(base),
    showAdded: false,
  });
  await hidden.quick();
  assert.equal(hidden.commits.length, 0);
  assert.match(hidden.status(), /卡片显示入库时间/);
  const empty = harness({ items: base });
  await empty.quick();
  assert.equal(empty.commits.length, 0);
  assert.match(empty.status(), /先点“完整同步”/);
  const legacy = harness({
    items: base,
    server: cached(base, { latest_added_at: "" }),
  });
  await legacy.quick();
  assert.equal(legacy.commits.length, 0);
  assert.match(legacy.status(), /缓存里没有入库时间/);
});
test("quick update restarts when new entries arrive mid-scan and de-duplicates them", async () => {
  const base = old(200);
  let added = false;
  const h = harness({
    items: [...fresh(1, 70), ...base],
    server: cached(base),
    onVisit(page, state) {
      if (page === 2 && !added) {
        added = true;
        state.items.unshift(...fresh(71, 71));
      }
    },
  });
  await h.quick();
  assert.equal(h.commits.length, 1, h.status());
  assert.equal(h.commits[0].items.length, 271);
  assert.deepEqual(h.visited, [2, 1, 2]);
});
test("panel status shows cache age and recommends a periodic full sync", async () => {
  const base = old(10);
  const stale = harness({
    items: base,
    server: cached(base, {
      full_synced_at: new Date(Date.now() - 10 * 24 * HOUR).toISOString(),
    }),
  });
  await stale.open();
  assert.match(
    stale.status(),
    /缓存 10 条，上次完整同步：10 天前。建议做一次完整同步/,
  );
  const recent = harness({ items: base, server: cached(base) });
  await recent.open();
  assert.match(recent.status(), /今天。日常点“快速更新”即可/);
  const none = harness();
  await none.open();
  assert.match(none.status(), /还没有目录缓存/);
});
test("quick update after a full sync only commits the new entries' additions", async () => {
  const base = old(130);
  const h = harness({ items: base });
  await h.run();
  h.state.items.unshift(...fresh(1, 2).map((item) => ({ ...item, score: -1 })));
  await h.quick();
  assert.equal(h.commits.length, 2, h.status());
  assert.equal(h.commits[1].items.length, 132);
  assert.match(h.status(), /新增 2 条/);
});

test("throttled background timers do not turn a loaded page into a timeout", async () => {
  const h = harness({ throttled: true });
  await h.run();
  assert.equal(h.commits.length, 1, h.status());
  assert.deepEqual(h.visited, [2]);
});
test("waits between pages use the extension worker instead of page timers", async () => {
  const h = harness();
  await h.run();
  assert.equal(h.commits.length, 1, h.status());
  assert.ok(h.sleeps.includes(1000));
});
