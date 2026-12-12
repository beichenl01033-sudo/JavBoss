(() => {
  if (window.top !== window || location.origin !== "https://ltxlib.dpdns.org")
    return;
  const model = globalThis.JavBossLtxCatalog;
  const DAY = 24 * 60 * 60 * 1000;
  // Re-read a day before the last known ingest time so late writes are caught.
  const OVERLAP = DAY;
  const FULL_SYNC_REMINDER_DAYS = 7;
  const ALL = "全部作品";
  const PENDING = "未收录于 Jasna 汇总表，信息或链接待确认";
  const INGEST_SORT = "按入库时间";
  const panel = document.createElement("aside");
  panel.className = "javboss-ltx-sync";
  panel.setAttribute("aria-label", "JavBoss LTX 目录同步");
  const details = document.createElement("details");
  const heading = document.createElement("summary");
  heading.textContent = "JavBoss · LTX 目录同步";
  const status = document.createElement("p");
  status.setAttribute("role", "status");
  status.textContent =
    "同步完成后，JavBoss 可显示本站收录角标。只读取番号和状态，不下载视频。";
  const button = (label, title) => {
    const el = document.createElement("button");
    el.type = "button";
    el.textContent = label;
    if (title) el.title = title;
    return el;
  };
  const quick = button("快速更新", "只读取上次同步后新入库的作品");
  const start = button("完整同步", "读取全部作品；中断后可继续");
  const reset = button("从头完整同步");
  const stop = button("暂停");
  stop.disabled = true;
  details.append(heading, status, quick, start, reset, stop);
  panel.appendChild(details);
  document.body.appendChild(panel);
  let running = false;
  let stopped = false;
  // Chromium runs page timers about once a minute in background tabs, which
  // would stretch each page to minutes; the extension worker's timers are not
  // throttled that way. Page timers remain the fallback.
  const pause = async (ms) => {
    try {
      const response = await chrome.runtime.sendMessage({
        type: "JAVBOSS_LTX_CATALOG",
        action: "sleep",
        ms,
      });
      if (response?.ok) return;
    } catch {
      /* Fall back to a page timer. */
    }
    await new Promise((resolve) => setTimeout(resolve, ms));
  };
  const text = (el) => (el?.textContent || "").trim();
  const findButton = (value) =>
    Array.from(document.querySelectorAll("button")).find(
      (el) => !panel.contains(el) && text(el) === value,
    );
  const send = async (action, payload) => {
    const response = await chrome.runtime.sendMessage({
      type: "JAVBOSS_LTX_CATALOG",
      action,
      payload,
    });
    if (!response?.ok)
      throw new Error(response?.error || "扩展连接已中断，请刷新页面后重试");
    return response;
  };
  const daysSince = (value) =>
    Math.max(0, Math.floor((Date.now() - Date.parse(value)) / DAY));
  const ago = (days) => (days === 0 ? "今天" : `${days} 天前`);
  async function waitFor(read, timeout = 30000) {
    const deadline = Date.now() + timeout;
    for (;;) {
      if (stopped) throw new Error("已暂停，检查点和旧缓存已保留");
      const value = read();
      if (value) return value;
      // Background windows throttle timers to about once a minute, so one
      // sleep can outlast the deadline; only give up after a fresh check.
      if (Date.now() >= deadline)
        throw new Error(
          "页面加载超时或需要验证，请在浏览器处理后继续；检查点已保留",
        );
      await pause(150);
    }
  }
  function readPage() {
    const pager = document.querySelector("nav.main-pager");
    if (
      !pager ||
      pager.querySelector('input[aria-label="跳转到页码"]')?.disabled
    )
      return null;
    const match = text(pager.querySelector(".pager-summary")).match(
      /第\s*(\d+)\s*\/\s*(\d+)\s*页/,
    );
    const count = (title) =>
      Number(
        text(document.querySelector(`button[title="${title}"]`)).replace(
          /\D/g,
          "",
        ),
      );
    if (!match) return null;
    return {
      page: Number(match[1]),
      pages: Number(match[2]),
      total: count(ALL),
      confirmed: count("Jasna 汇总表已收录，信息与链接已核对"),
      pending: count(PENDING),
      items: Array.from(
        document.querySelectorAll("article.card[data-code]"),
      ).map((el) => ({
        code: el.getAttribute("data-code"),
        pending: Boolean(
          el.querySelector('.badge[title="未收录于 Jasna 汇总表，待确认"]'),
        ),
        added: el.querySelector("time.added")?.getAttribute("datetime") || "",
      })),
    };
  }
  async function goTo(page) {
    const current = await waitFor(readPage);
    if (current.page === page) return current;
    const input = document.querySelector(
      'nav.main-pager input[aria-label="跳转到页码"]',
    );
    const form = input?.closest("form");
    if (!input || !form) throw new Error("找不到分页控件，站点结构可能已变化");
    // Use the site's normal controls, never custom requests or encrypted API hooks.
    input.value = String(page);
    input.dispatchEvent(new Event("input", { bubbles: true }));
    form.requestSubmit();
    return waitFor(() => {
      const result = readPage();
      return result?.page === page ? result : null;
    });
  }
  async function browseMode(mode) {
    let control = findButton(mode);
    const settings = document.querySelector('button[aria-label="设置"]');
    if (!control) {
      settings?.click();
      control = await waitFor(() => findButton(mode));
    }
    // The mode buttons sit in the settings panel and their aria-pressed lags
    // behind clicks made while it is closed; the pager is the reliable signal.
    const paged = () => Boolean(document.querySelector("nav.main-pager"));
    const wasWaterfall = !paged();
    try {
      if (
        mode === "分页" &&
        document
          .querySelector('button[title="列表中隐藏已添加与想看（想看页保留）"]')
          ?.getAttribute("aria-checked") === "true"
      )
        throw new Error("请先在新站设置中关闭“隐藏已下载”，再同步完整目录");
      if ((mode === "分页") !== paged()) control.click();
    } finally {
      if (settings?.getAttribute("aria-expanded") === "true") settings.click();
    }
    await waitFor(() => (mode === "分页") === paged());
    return wasWaterfall;
  }
  const sortTrigger = () =>
    document.querySelector(
      'button[aria-haspopup="menu"][aria-controls^="sort-menu"]',
    );
  const sortLabel = () => sortTrigger()?.getAttribute("aria-label") || "";
  function readSort() {
    const pill = document.querySelector('button.opt[aria-pressed="true"]');
    return pill ? { pill: pill.title } : { menu: sortLabel() };
  }
  async function chooseMenuSort(name) {
    const before = sortLabel();
    const trigger = sortTrigger();
    if (!trigger) throw new Error("找不到排序菜单，站点结构可能已变化");
    if (trigger.getAttribute("aria-expanded") !== "true") trigger.click();
    const item = await waitFor(() =>
      Array.from(document.querySelectorAll('[role="menuitemradio"]')).find(
        (el) => (el.getAttribute("aria-label") || "").startsWith(name),
      ),
    );
    item.click();
    await waitFor(() => sortLabel().startsWith(name) && sortLabel() !== before);
    if (sortTrigger()?.getAttribute("aria-expanded") === "true")
      sortTrigger().click();
    return sortLabel();
  }
  const newestFirst = () =>
    sortLabel().startsWith(INGEST_SORT) && sortLabel().includes("新→旧");
  async function sortByIngest() {
    const saved = readSort();
    if (!newestFirst()) {
      await chooseMenuSort(INGEST_SORT);
      // Choosing the active field again flips the direction.
      if (!newestFirst()) await chooseMenuSort(INGEST_SORT);
      if (!newestFirst())
        throw new Error(
          "无法切换为“按入库时间（新→旧）”排序，站点结构可能已变化",
        );
    }
    return saved;
  }
  async function restoreSort(saved) {
    if (saved.pill) {
      const pill = document.querySelector(`button.opt[title="${saved.pill}"]`);
      if (pill && pill.getAttribute("aria-pressed") !== "true") pill.click();
      return;
    }
    const name = saved.menu.split("（")[0];
    if (!name || saved.menu === sortLabel()) return;
    await chooseMenuSort(name);
    if (saved.menu !== sortLabel()) await chooseMenuSort(name);
  }
  const segment = (title) => document.querySelector(`button[title="${title}"]`);
  async function showList(title) {
    const control = segment(title);
    if (!control) throw new Error("找不到状态筛选按钮，站点结构可能已变化");
    if (control.getAttribute("aria-pressed") !== "true") control.click();
    await waitFor(
      () => segment(title)?.getAttribute("aria-pressed") === "true",
    );
  }
  function requireHome() {
    if (
      location.search ||
      document.querySelector('input[aria-label="搜索作品"]')?.value ||
      segment(ALL)?.getAttribute("aria-pressed") !== "true"
    )
      throw new Error(
        "请切换为简体中文，打开 https://ltxlib.dpdns.org/ 首页并清空搜索和筛选，再同步完整目录",
      );
    if (document.querySelector('button[title="返回全部"]'))
      throw new Error("请退出“想看”或其他个人筛选，再同步完整目录");
  }
  async function session(task) {
    if (running) return;
    running = true;
    stopped = false;
    quick.disabled = start.disabled = reset.disabled = true;
    stop.disabled = false;
    const restore = [];
    try {
      requireHome();
      status.textContent = await task(restore);
    } catch (error) {
      status.textContent = error?.message || "同步失败，旧缓存保留";
    } finally {
      // Best effort: a closed tab cannot restore its temporary browse preferences.
      const wasStopped = stopped;
      stopped = false;
      for (const step of restore.reverse()) {
        try {
          await step();
        } catch {
          /* Restore on the next manual visit if verification blocks UI. */
        }
      }
      stopped = wasStopped;
      running = false;
      quick.disabled = start.disabled = reset.disabled = false;
      stop.disabled = true;
    }
  }
  async function fullSync(restart, restore) {
    if (restart) await send("clear");
    const saved = (await send("load")).checkpoint;
    if (await browseMode("分页")) restore.push(() => browseMode("瀑布流"));
    // Hidden/downloaded and want filters must not silently produce a partial index.
    const first = await goTo(1);
    model.validatePage(first, 1, first);
    const snapshot = {
      total: first.total,
      confirmed: first.confirmed,
      pending: first.pending,
      page: 0,
      pages: first.pages,
      latestAddedAt: "",
      items: [],
    };
    if (
      saved &&
      (saved.total !== first.total ||
        saved.confirmed !== first.confirmed ||
        saved.pending !== first.pending)
    )
      throw new Error("目录计数已变化，请使用“从头完整同步”；旧缓存保留");
    for (let page = 1; page <= first.pages; page++) {
      status.textContent = `${saved && page <= saved.page ? "核对检查点" : "读取目录"}：${page} / ${first.pages} 页，请勿更改筛选或关闭此标签页。`;
      const current = await goTo(page);
      model.validatePage(current, page, first);
      if (
        saved &&
        page <= saved.page &&
        JSON.stringify(model.strip(current.items)) !==
          JSON.stringify(saved.items.slice((page - 1) * 60, page * 60))
      )
        throw new Error("目录内容已变化，请使用“从头完整同步”；旧缓存保留");
      snapshot.items = model.append(snapshot.items, current);
      snapshot.latestAddedAt = model.latest(
        current.items,
        snapshot.latestAddedAt,
      );
      snapshot.page = page;
      if (!saved || page >= saved.page) await send("checkpoint", snapshot);
      if (page < first.pages) await pause(1000);
    }
    if (stopped) throw new Error("已暂停，检查点和旧缓存已保留");
    model.complete(snapshot);
    stop.disabled = true;
    status.textContent = "完整性核对通过，正在保存到 JavBoss…";
    const result = await send("commit", { ...snapshot, mode: "full" });
    const hint = snapshot.latestAddedAt
      ? "以后日常点“快速更新”即可。"
      : "未读到入库时间，快速更新不可用：请在新站设置中开启“卡片显示入库时间”后再完整同步一次。";
    return `同步成功：${result.total} 条（已确认 ${snapshot.confirmed} / 待确认 ${snapshot.pending}）。JavBoss 约一分钟内刷新角标。${hint}`;
  }
  // Reads pages newest-first until entries older than `cutoff`. Returns null
  // when the catalogue changes mid-scan so the caller can start over.
  async function scanNewest(cutoff) {
    const first = await goTo(1);
    model.validatePage(first, 1, first);
    const items = [];
    let last = Infinity;
    let page = 1;
    for (; page <= first.pages; page++) {
      status.textContent = `快速更新：读取第 ${page} 页新入库作品…`;
      const current = page === 1 ? first : await goTo(page);
      if (
        current.total !== first.total ||
        current.pending !== first.pending ||
        current.pages !== first.pages
      )
        return null;
      model.validatePage(current, page, first);
      const result = model.reachedCutoff(current.items, cutoff, last);
      last = result.last;
      items.push(...current.items);
      if (result.reached) break;
      if (page < first.pages) await pause(1000);
    }
    return { counts: first, items, pages: Math.min(page, first.pages) };
  }
  async function scanPending(counts, restore) {
    if (counts.pending === 0) return [];
    restore.push(() => showList(ALL));
    await showList(PENDING);
    const initial = { ...counts, pages: Math.ceil(counts.pending / 60) };
    await waitFor(() => {
      const current = readPage();
      return (
        current?.pages === initial.pages &&
        current.items.length > 0 &&
        current.items.every((item) => item.pending)
      );
    });
    let items = [];
    for (let page = 1; page <= initial.pages; page++) {
      status.textContent = `快速更新：核对待确认状态 ${page} / ${initial.pages} 页…`;
      const current = await goTo(page);
      model.validatePage(current, page, initial, counts.pending);
      if (!current.items.every((item) => item.pending))
        throw new Error(
          "待确认列表里出现了已确认作品，站点结构可能已变化；旧缓存保留",
        );
      items = model.append(items, current);
      if (page < initial.pages) await pause(1000);
    }
    await showList(ALL);
    return items.map((item) => item.code);
  }
  async function quickSync(restore) {
    const base = (await send("catalog")).catalog;
    if (!base?.complete)
      throw new Error("JavBoss 中还没有完整目录，请先点“完整同步”");
    if (!base.latest_added_at)
      throw new Error(
        "缓存里没有入库时间，请先完整同步一次（需开启新站设置“卡片显示入库时间”）",
      );
    const cutoff = Date.parse(base.latest_added_at) - OVERLAP;
    if (await browseMode("分页")) restore.push(() => browseMode("瀑布流"));
    const sort = await sortByIngest();
    restore.push(() => restoreSort(sort));
    // The list re-renders asynchronously after the sort change.
    const sorted = await waitFor(() => {
      const current = readPage();
      if (!current?.items.length) return null;
      if (current.items.some((item) => !item.added)) return current;
      try {
        model.reachedCutoff(current.items, Infinity);
        return current;
      } catch {
        return null;
      }
    });
    model.reachedCutoff(sorted.items, Infinity);
    let scan = null;
    for (let attempt = 1; attempt <= 3 && !scan; attempt++) {
      scan = await scanNewest(cutoff);
      if (!scan && attempt < 3) await pause(2000);
    }
    if (!scan)
      throw new Error("新站目录正在更新，请稍后再点“快速更新”；旧缓存保留");
    const { counts } = scan;
    const merged = model.merge(base.items, scan.items);
    const diff = merged.items.length - counts.total;
    if (diff > 0)
      throw new Error(
        `新站比缓存少了 ${diff} 部（可能有下架），快速更新无法判断是哪些，请点“完整同步”；旧缓存保留`,
      );
    if (diff < 0)
      throw new Error(
        `还有 ${-diff} 部作品没有出现在新入库列表里，请点“完整同步”；旧缓存保留`,
      );
    let items = merged.items;
    let changed = merged.changed;
    if (items.filter((item) => item.pending).length !== counts.pending) {
      const pending = await scanPending(counts, restore);
      const applied = model.applyPending(items, pending);
      items = applied.items;
      changed += applied.changed;
    }
    const snapshot = model.complete({
      total: counts.total,
      confirmed: counts.confirmed,
      pending: counts.pending,
      latestAddedAt: model.latest(scan.items, base.latest_added_at),
      items,
    });
    if (stopped) throw new Error("已暂停，旧缓存已保留");
    stop.disabled = true;
    status.textContent = "核对通过，正在保存到 JavBoss…";
    const result = await send("commit", { ...snapshot, mode: "incremental" });
    const days = daysSince(result.fullSyncedAt || base.full_synced_at);
    const reminder =
      days >= FULL_SYNC_REMINDER_DAYS
        ? `距上次完整同步已 ${days} 天，建议找时间完整同步一次。`
        : "";
    return `快速更新完成：读取 ${scan.pages} 页，新增 ${merged.added} 条，状态变化 ${changed} 条；共 ${result.total} 条（已确认 ${snapshot.confirmed} / 待确认 ${snapshot.pending}）。${reminder}`;
  }
  async function showCacheStatus() {
    try {
      const catalog = (await send("status")).catalog;
      if (running) return;
      if (!catalog?.complete) {
        status.textContent = "JavBoss 中还没有目录缓存，请先点“完整同步”。";
        return;
      }
      const days = daysSince(catalog.full_synced_at);
      const advice = !catalog.latest_added_at
        ? "缓存里没有入库时间，需要先完整同步一次才能快速更新。"
        : days >= FULL_SYNC_REMINDER_DAYS
          ? "建议做一次完整同步，校准下架和状态变化。"
          : "日常点“快速更新”即可。";
      status.textContent = `JavBoss 缓存 ${catalog.total} 条，上次完整同步：${ago(days)}。${advice}`;
    } catch (error) {
      if (!running) status.textContent = error?.message || status.textContent;
    }
  }
  details.addEventListener("toggle", () => {
    if (details.open && !running) showCacheStatus();
  });
  quick.addEventListener("click", () => session(quickSync));
  start.addEventListener("click", () =>
    session((restore) => fullSync(false, restore)),
  );
  reset.addEventListener("click", () =>
    session((restore) => fullSync(true, restore)),
  );
  stop.addEventListener("click", () => {
    stopped = true;
  });
})();
