# Chromium verification raster

`changed-year-chromium.png` is the original page raster read by the PDF verifier
in the real Chromium acceptance test. It contains only the fictional public
`QRed_Clear_Control.pdf` fixture, its fresh demonstration-key seal, and the
test's visible year edit from 2037 to 2032. It contains no private document data.

The capture comes from the `changed-year-watermarks` case in GitHub Actions run
[47167846506](https://github.com/greyphilosophy/QRed/actions/runs/47167846506),
artifact `15757755261`, at commit
`9d355517502ad36d4cf3cebfd6bb23350e44b686`. The test retains the actual first
full-page canvas `ImageData` during verification, then encodes it after scanning.
The decoder receives the same pixels without diagnostic modifications.

`expected.json` records the PNG/pixel and originating PDF hashes, ordinary PDF
raster dimensions and page bounds, published demonstration public key, and
exact signed payload. The expected payload and public key are assertion inputs
only; they are never passed into optical scanning. The full fresh-seal browser
acceptance test remains responsible for subsequently detecting the changed
year through normal OCR.

This raster matters because the original decoder recovers a Node-rendered copy
of the same PDF but misses these Chromium pixels. A freshly generated Node PNG
does not reproduce that regression. The original pale watermark is version 23,
level L, mask 7. The white year patch does not touch reserved QR structures.
