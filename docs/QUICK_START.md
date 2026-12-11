# QRed development quick start

Read [AGENTS.md](../AGENTS.md), [architecture](ARCHITECTURE.md) and
[documentation map](README.md). Follow the pinned prerequisites in
[development checks](DEVELOPMENT.md).

## Start the frontend

With Node 24:

```sh
cd frontend
npm ci
npm start
```

For sealing and checking, see the [user guide](USER_GUIDE.md). Local-key
operations use the static frontend; optional account sealing needs the Worker.

## Run tests

From the repository root after installing Python 3.12, Poppler and Chromium:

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

For a W3C credential in PDF417, choose Camera or File and include one barcode. Birth certificates use the usual signed-field review. On a license, open **Outside signature coverage** to see which barcode fields the issuer’s proof leaves unsigned. Choose or photograph the card front under **Compare with paper** to review the signed values against the print.
