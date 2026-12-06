# CI workload rebalancing

> Historical optimization report. Measurements and PR descriptions refer to the recorded revision, not a guarantee of current CI performance. See the [current CI guide](CI_SHARDING.md).


Previous [successful optimized run](https://github.com/greyphilosophy/QRed/actions/runs/47475495362): 4m22s wall-clock. Longest jobs: 243s deployment catch-all, 226s single-worker sealed OCR, 220s photo intensive, 178s frontend fast shard 2.

This PR reuses existing runners: four deployment test classes move to the less-loaded deployment-document job, guided photo review moves to the less-loaded photo-other job, and navigationRestoration.test.js moves from the fast Vitest shards to the existing PDF-and-scanning heavy lane.

The pytest collection guard checks every browser test is assigned once. The new frontend-ownership guard checks that the moved test is excluded from both fast shards and included exactly once in the heavy PDF lane.

GitHub Actions concurrency uses the PR number to cancel superseded PR commits. Main pushes use their own run IDs and are never cancelled by this rule.

The original sealing-to-OCR acceptance suite remains on one worker with real recognition and all assertions intact. Confirm speed improvements with successful complete runs, including variable runner-queue time.