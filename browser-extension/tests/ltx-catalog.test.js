const test = require("node:test");
const assert = require("node:assert/strict");
const {
  validatePage,
  append,
  complete,
  latest,
  reachedCutoff,
  merge,
  applyPending,
} = require("../content/ltx-catalog-model.js");

function page(number, total = 65) {
  return {
    page: number,
    pages: 2,
    total,
    confirmed: total - 1,
    pending: 1,
    items: Array.from({ length: number === 1 ? 60 : total - 60 }, (_, i) => ({
      code: `ABC-${(number - 1) * 60 + i}`,
      pending: number === 2 && i === 0,
    })),
  };
}
test("full catalogue requires ordered pages, exact totals, unique normalized codes and matching statuses", () => {
  const first = page(1),
    last = page(2);
  validatePage(first, 1, first);
  validatePage(last, 2, first);
  const snapshot = { ...first, items: append(append([], first), last) };
  assert.equal(complete(snapshot).items.length, 65);
  assert.throws(() =>
    complete({ ...snapshot, items: snapshot.items.slice(1) }),
  );
  assert.throws(() => complete({ ...snapshot, pending: 2, confirmed: 63 }));
  assert.throws(() => validatePage({ ...last, total: 66 }, 2, first));
  assert.throws(() => validatePage({ ...last, page: 1 }, 2, first));
  assert.throws(() =>
    validatePage({ ...last, items: last.items.slice(1) }, 2, first),
  );
  assert.throws(() => append([{ code: "abc_60", pending: false }], last));
  assert.throws(() =>
    validatePage(
      { ...first, items: [{ code: "../bad", pending: false }] },
      1,
      first,
    ),
  );
});

test("quick update helpers merge new entries, rebuild statuses and enforce newest-first ingest order", () => {
  const base = [
    { code: "ABC-001", pending: false },
    { code: "ABC-002", pending: true },
  ];
  const merged = merge(base, [
    { code: "abc_002", pending: false, added: "2026-12-11T00:00:00Z" },
    { code: "NEW-001", pending: true, added: "2026-12-12T00:00:00Z" },
    { code: "NEW-001", pending: true, added: "2026-12-12T00:00:00Z" },
  ]);
  assert.deepEqual(merged, {
    items: [
      { code: "ABC-001", pending: false },
      { code: "ABC-002", pending: false },
      { code: "NEW-001", pending: true },
    ],
    added: 1,
    changed: 1,
  });
  assert.equal(base[1].pending, true);
  const applied = applyPending(merged.items, ["abc-001"]);
  assert.equal(applied.changed, 2);
  assert.deepEqual(
    applied.items.map((item) => item.pending),
    [true, false, false],
  );
  assert.throws(() => applyPending(merged.items, ["GONE-001"]), /完整同步/);
  const cutoff = Date.parse("2026-12-11T12:00:00Z");
  assert.deepEqual(
    reachedCutoff(
      [{ added: "2026-12-12T00:00:00Z" }, { added: "2026-12-11T13:00:00Z" }],
      cutoff,
    ).reached,
    false,
  );
  assert.equal(
    reachedCutoff([{ added: "2026-12-11T11:00:00Z" }], cutoff).reached,
    true,
  );
  assert.throws(
    () =>
      reachedCutoff(
        [{ added: "2026-12-11T00:00:00Z" }, { added: "2026-12-12T00:00:00Z" }],
        cutoff,
      ),
    /排序/,
  );
  assert.throws(() => reachedCutoff([{ added: "" }], cutoff), /入库时间/);
  assert.equal(
    latest(
      [{ added: "2026-12-11T09:10:54.433Z" }, { added: "bad" }],
      "2026-12-10T00:00:00Z",
    ),
    "2026-12-11T09:10:54.433Z",
  );
  assert.equal(
    latest([], "2026-12-10T00:00:00.000Z"),
    "2026-12-10T00:00:00.000Z",
  );
});

test("pending-only pages are validated against the pending count", () => {
  const counts = { total: 200, confirmed: 130, pending: 70, pages: 2 };
  const pendingPage = (number) => ({
    ...counts,
    page: number,
    items: Array.from({ length: number === 1 ? 60 : 10 }, (_, i) => ({
      code: `P-${number}-${i}`,
      pending: true,
    })),
  });
  validatePage(pendingPage(1), 1, counts, 70);
  validatePage(pendingPage(2), 2, counts, 70);
  assert.throws(() => validatePage(pendingPage(2), 2, counts));
  assert.throws(() =>
    validatePage(
      { ...pendingPage(1), total: 100001, confirmed: 99931 },
      1,
      {
        ...counts,
        total: 100001,
        confirmed: 99931,
      },
      70,
    ),
  );
});
