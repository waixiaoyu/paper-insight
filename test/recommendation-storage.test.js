import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import vm from "node:vm";

const app = await readFile(new URL("../public/app.js", import.meta.url), "utf8");
function browser() {
  const legacy = new Map([["paper-insight:weekly", '[{"key":"old"}]']]);
  const db = new Map([["current", {reportKey:"new"}]]);
  const context = {
    state: {}, storageKeys: {reports:"paper-insight:weekly"}, scoringRulesVersion:"v1",
    localStorage: {
      getItem: key => legacy.get(key) ?? null,
      removeItem: key => legacy.delete(key),
      setItem: () => { throw new DOMException("quota", "QuotaExceededError"); }
    },
    checkpoint: async (op, data, key = "current") => {
      if (op === "get") return structuredClone(db.get(key));
      if (context.full) throw new DOMException("quota", "QuotaExceededError");
      db.set(key, structuredClone(data));
    }
  };
  vm.runInNewContext(app.slice(app.lastIndexOf("\n", app.indexOf("function loadReports(")),
    app.indexOf("function replaceStoredReport(")).trimEnd().replace(/async$/, ""), context);
  return {context, legacy, db};
}

test("history migrates and reloads alongside unfinished analysis with localStorage full", async () => {
  const {context, legacy, db} = browser();
  const history = await context.loadReports();
  assert.equal(history[0].key, "old");
  assert.equal(legacy.size, 0);
  context.state.reports = [{key:"new"}, ...history];
  await context.persistReports();
  assert.deepEqual((await context.loadReports()).map(r => r.key), ["new","old"]);
  assert.equal(db.get("current").reportKey, "new");
});

test("failed migration retains original history and failed saves are explained", async () => {
  const {context, legacy} = browser();
  context.full = true;
  context.state.reports = await context.loadReports();
  assert.equal(context.state.reports[0].key, "old");
  assert.equal(legacy.size, 1);
  await assert.rejects(async () => context.persistReports(), /浏览器.*空间/);
});
