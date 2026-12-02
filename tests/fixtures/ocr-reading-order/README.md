# Original-pixel banner reading-order regression

These are saved independent OCR observations of three fictional unchanged
documents and one altered policy from the frozen 198-image watermark experiment. They contain no real
personal document data. The primary reader omitted all or part of an
"Orientation Complete" banner. Later crop recognition recovered genuine banner
words around photograph y=700; the previous empty-index insertion appended
them after the footer around y=1500.

`readings.json` preserves the original observed words, independent accepted crop
words and coordinates, exact source/crop pixel identities, and hashes of the
full benchmark records. The two clean serif cases recovered only "Complete";
their remaining missing "Orientation" must not be filled from the reference.
The low-resolution case recovered both words but still misread "year" as
"vear:". That unrelated discrepancy must remain.

The expected wording is used only after insertion for comparison. The insertion
helper receives only observed words, new crop words, and crop coordinates. This
fixture tests placement and comparison without repeating OCR or pretending to
measure a new recognition improvement. Original images and full records are in
the separately preserved `qred-ocr-watermark-experiments.zip` package.

The policy crop contains the confident fragments "aved" and "for", with 13×5
and 7×14 pixel boxes separated by 76 pixels. It passed the old confidence gate,
but that geometry does not establish one continuous reading lane. Preserve a
localized inspection rather than inventing a position for those fragments in
the transcript. This is an intentional conservative exception, not a claim
that the addition has disappeared or that its exact wording was recognized.
