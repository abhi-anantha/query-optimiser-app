/*
 * Load-time probe for the heavy app functions. Paste it into the browser console of the tenant
 * tab that already has Query Optimiser open (a deployed app), or of http://localhost:3000 (the
 * dev server). It needs no token: it calls the functions with the session you are signed in with,
 * one call at a time, so each timing is the call alone.
 *
 *   await measureLoad();                       // 7 and 14 days, both heavy functions
 *   await measureLoad({ days: [7, 14, 30] });  // other windows
 *   await measureLoad({ functions: ["assetWorkspaceSummary"] });
 *
 * Each row reports: HTTP status, wall time, response size, and (when the function returns it)
 * the backend's own stage timings, which show where the time went. A status of 541 means the
 * platform killed the call at its 120 s limit; read the stages of the nearest window that finished.
 * The functions are read-only. Heavy windows run real Grail queries and cost real query spend,
 * so keep the default windows unless you need more.
 */
async function measureLoad({ days = [7, 14], functions = ["assetWorkspaceSummary", "queriesBilled"] } = {}) {
  const onDevServer = ["localhost", "127.0.0.1"].includes(location.hostname);
  const base = onDevServer ? "/api/" : "/platform/app-engine/app-functions/v1/apps/my.query.optimiser/api/";
  const rows = [];
  for (const windowDays of days) {
    for (const fn of functions) {
      const to = new Date();
      const from = new Date(to.getTime() - windowDays * 86_400_000);
      const started = performance.now();
      let status = "network error";
      let sizeKB = 0;
      let stages = "";
      try {
        const res = await fetch(base + fn, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ from: from.toISOString(), to: to.toISOString() }),
        });
        status = res.status;
        const text = await res.text();
        sizeKB = Math.round(text.length / 1024);
        try {
          const diagnostics = JSON.parse(text).diagnostics;
          if (diagnostics) {
            stages = Object.entries(diagnostics.stagesMs)
              .map(([name, ms]) => `${name} ${(ms / 1000).toFixed(1)}s`)
              .join(", ");
          }
        } catch {
          // A non-JSON body (an error envelope) has no stage timings.
        }
      } catch (err) {
        status = `network error: ${err && err.message}`;
      }
      rows.push({ function: fn, days: windowDays, status, seconds: +((performance.now() - started) / 1000).toFixed(1), sizeKB, backendStages: stages });
    }
  }
  console.table(rows);
  return rows;
}
