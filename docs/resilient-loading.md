# Loading large timeframes

Large tenants have a lot of billing and query data. Query Optimiser is built so you see useful results quickly and are never left on a blank screen or at a dead end, however long the timeframe.

## What you see

**It loads by itself.** On **Prioritise** and **Query Explorer** there is nothing to start and no window to pick. Choose a timeframe and the app loads it.

**A recent window can appear first.** For a long timeframe, the app may show a shorter recent window, such as the last 7 days, while the full timeframe finishes. A short line above the results always says which window you are looking at, for example "Showing the last 7 days. Extending to the last 14 days." Every window shown is complete and exact for its own dates. The app never shows partial figures as if they were final.

**Your view doesn't move while you read.**
- When the full timeframe arrives just after the first view appeared, it replaces it automatically.
- If you have been reading the shorter window for a while, the app leaves it in place and shows a button, **Show the last 14 days**, so the page doesn't change under you.
- To stay on the shorter window, choose **Keep the last 7 days**. The longer window is then not offered. If you change your mind, choose **Load the last 14 days**.

**Every tab agrees.** Trend Analysis and the other tabs follow the window on screen, so numbers from different windows are never mixed.

**Query Explorer** shows the newest 7 days first and then the full timeframe. Costs, GiB and executions are exact.

**Repeat visits are faster.** The app remembers how long loads took on your browser and uses that to choose a sensible window to start with.

## When something is slow or fails

| Situation | What the app does |
|---|---|
| A load takes longer than usual | After about 45 seconds with nothing on screen, the line says so and offers shorter windows to show, such as today or the last 2 hours. |
| A window is too large for the tenant right now | The app tries a shorter window and says which one did not finish. It retries once by itself. |
| A longer window can't be loaded while a shorter one is on screen | The shorter window stays. The line says the longer one is too large, with **Try again**. |
| The connection to the app is lost | The app retries once quietly. If it still can't connect, it says "Can't reach the app" with **Try again**. |

The app never waits forever, and the line always says what is happening and what you can do next.
