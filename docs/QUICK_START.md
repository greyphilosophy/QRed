# QRed development quick start

Read [AGENTS.md](../AGENTS.md), [architecture](ARCHITECTURE.md) and
[documentation map](README.md). Follow the pinned prerequisites in
[development checks](DEVELOPMENT.md).

## Start the frontend

Use the [pinned Node version](../.node-version).

```sh
cd frontend
npm ci
npm start
```

The static frontend supports local keys. Account signing requires the Worker.
See the [user guide](USER_GUIDE.md) for sealing and checking.

## Run tests

From the repository root after installing Python 3.12, Poppler and Chromium,
run the checks you need.

```sh
make doctor
make check-docs
make check-fast
make check-full
make test-ocr
make test-scanner
make list-tests FEATURE=ocr LEVEL=acceptance
make reproduce CASE=black-banner
```

The shared runner starts and stops its own preview. See [test inventory](TEST_INVENTORY.md),
[regression lab](REGRESSION_LAB.md), and [deployment](DEPLOYMENT.md).
Physical and live deployment checks remain separate.
