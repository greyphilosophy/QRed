# QRed user guide

Open [qred.org](https://qred.org/) or its [standalone verifier](https://qred.org/verify.htm).
No native app is required.

## Seal a PDF

Choose **Seal PDF**, one PDF, a layout and a signing method. Review the
downloaded file, especially form values. QRed validates the appearance of
supported form fields before signing. Unsupported forms or missing required
font data stop sealing. If any page uses a layout that can add a footer,
QRed flattens the fields throughout the PDF. Otherwise the output keeps
the supported fields. A receipt authenticates saved bytes and appearances.
Interactive behavior can vary across PDF viewers.

If QRed cannot load its PDF tools after a site update, go online and open
[Seal PDF](https://qred.org/#/seal) in a new tab. Choose the PDF again.
The original tab keeps any unsaved key. Save that key securely before
closing or refreshing the original tab.

### Local signing keys

Under **Private key (offline)**, select an option from **New key algorithm**
and choose **Generate key pair**.

- **Ed25519** is the default and uses the least space.
- **ML-DSA-44** is the compact post-quantum option. A short page can fit
  in one QR code. Longer pages may need multiple codes or extra sheets.
- **ML-DSA-65** targets a higher security category. Each page signature
  alone needs more than one QR code. Choose automatic placement or
  **Separate seal pages**. A manually placed single square cannot hold it.

The selected key signs every page and the finished PDF. Both post-quantum
options require a compatible verifier. Ask recipients to update any saved
offline copies. The [number of codes](COMPACT_SEALS_V3.md#multiple-qrs-for-one-page)
depends on the signature, page evidence and any public key identifier.

To reuse a key, open its private key file or paste the complete saved text.
QRed recognizes the algorithm and derives the public key. The selector
only affects newly generated pairs. To switch algorithms, generate a new
pair and share its public key. Keep the old public key for earlier seals.

Use **Save private key** and keep that file secure. It is unencrypted and
anyone holding it can sign as you. Use **Save public key** to share only
the public file through a trusted channel. **Use public key to verify** selects
it on this device. The sealing form keeps keys in memory without uploading or saving them
in browser storage. Signing leaves the document and seal contents readable.

Key files have a 4 KiB limit. ML-DSA files carry a [QRed prefix](COMPACT_SEALS_V3.md#local-key-files)
that must stay intact. Existing Ed25519 files contain one raw 32-byte seed
or public key in Base64URL or standard Base64. QRed cannot import PEM,
SSH, hex or expanded private keys. Use the ordinary **Save public key**
file for offline verification.

If your organization already [publishes a signing key](EXTERNAL_KEYS.md#publish-a-didweb-key),
you can fill in **Public key identifier (optional)**. Enter a supported
decentralized identifier (DID) such as `did:web:records.example#signing`
or a cheqd mainnet DID. Ed25519 also supports the account identifiers
below. QRed signs the identifier into each local seal.
It stays in memory while you use the form. Reopening the same key keeps
the identifier, even if the file uses a different supported Base64 spelling.
Replacing the private key clears the identifier. QRed does not save it as a
preference. Anyone with the seal can read it. Use an identifier shared across documents
and keep private details out of it. Sealing makes no lookup. Recipients
need an updated verifier to read seals with this extra field.

### Publish an Ed25519 key on GitHub or GitLab

1. In **Private key (offline)**, generate a dedicated Ed25519 pair in
   QRed or open your existing QRed private key. Keep the private key safe.
2. Choose **Save SSH public key**. Open `qred-ed25519.pub` as text and
   copy the entire line beginning with `ssh-ed25519`.
3. Add that line in your account’s SSH key settings. Choose **Signing Key**
   on [GitHub](https://docs.github.com/en/authentication/connecting-to-github-with-ssh/adding-a-new-ssh-key-to-your-github-account)
   or **Signing** on [GitLab](https://docs.gitlab.com/user/ssh/). Only
   publish the public key. QRed never signs in to either service for you.
4. In **Public key identifier (optional)**, enter `github:Example` or
   `gitlab:Example`. Replace `Example` with your username without the `@`.
   Older QRed readers reject seals with these account identifiers. If you
   need compatibility, leave the field blank and share the identifier
   separately with recipients who have an updated reader.

### Account signing

The page number shows which page QRed is working on. Text recognition,
a second reading where supported, and preparation of seal data can still
take time on the last page. The sign-in links become available when ready.

Choose a configured Google, Microsoft or Amazon provider. After local
preparation, open its prepared sign-in link. Keep the original tab open,
return to it after login, and finish within the fixed five-minute document
session. Use **Check sign-in status** if needed; prepare again if expired.
Successful login alone is not a sealed PDF; final-file signing must complete.

The Worker receives unsalted page commitments, the finished-file fingerprint,
byte length, page counts and account/session metadata, not the PDF, text or
local private keys. Account seals expose provider, name/email and account
identifier to compatible readers. Provider identity does not establish legal
identity or organizational authority. See [account attestations](ACCOUNT_ATTESTATION.md).

### Layouts

**Watermarks**, with extra seal sheets if needed, is the default. Readable
watermarks preserve original dimensions. If any page needs an appendix,
the complete compressed bundle includes every original page's record,
including pages with readable watermarks. **Separate seal pages** leaves
originals unmarked. Each appended sheet carries up to six payload codes and a
navigation code. All pieces are needed.

Other layouts use verified watermark or conventional footer placement,
including Letter-to-Legal. Original sheets carry up to four payload codes.
Original-page-only layouts fail rather than silently omit required evidence.
Check reported fallbacks and output dimensions before printing.

Print at **100% / Actual size**. Pale watermarks start at 10% black; a verified
retry can use 13%. Dense content, scaling, lighting and photocopying affect
readability. Automatic placement looks for clear QR corners and checks a
simulated faint print. Test a physical copy before distributing a batch.
If dark artwork still makes scanning unreliable, choose **Separate seal pages**.
See [watermark recovery](WATERMARK_DECODING.md),
[readability requirements](WATERMARK_READABILITY_REQUIREMENTS.md) and
[document bundles](DOCUMENT_BUNDLES_V5.md).

### Edit individual pages

Choose **Edit page layouts**, select a thumbnail and change **Seal on this
page**. Pages set to **Default** follow the document layout. For example,
keep the default watermarks on a letter and put a visible QR in an empty
box on the receipt. Choose **Apply layouts** to keep the changes or
**Cancel** to discard the edits. Choosing another PDF clears page overrides.

| Page choice | What to expect |
| --- | --- |
| **Auto-positioned watermark** | QRed looks for a readable watermark on this page. If none fits, you choose the alternative. |
| **Place a pale watermark** | Position one pale square over the page. Text or graphics can make it unreadable. |
| **Place a visible QR** | Position one dark square in blank white space. Allow room for its clear border. |
| **Separate seal pages** | Leave this page unmarked. The appended sheets carry the entire document's signed records. |
| **Footer on larger paper** | Add three inches below the page while keeping the original content size. |
| **Footer with smaller content** | Shrink the content to fit the footer on the original paper size. |

The footer preview shows the minimum number of seal codes for your key.
The small first-page code opens QRed. Additional page evidence can require
more seal codes. If the minimum footer cannot fit, QRed identifies the page
before text recognition starts.

An **ML-DSA-65** signature needs multiple codes. With that key loaded,
both manual placements and **Use box** are unavailable. If you already
placed a square, choose **Edit** for the listed pages and pick another
layout, such as **Separate seal pages**. QRed keeps your existing choices
until you change them. A key that allows one code still needs room for the
page evidence.

If QRed suggests an empty outlined square, choose **Use box** to place a
visible QR there or **Ignore** to keep the current layout. Check that the
box is actually meant for a QR, especially on forms or preprinted paper.

Drag a square to move it or pull its corner to resize it. With the square
focused, use arrow keys to move it or Shift and arrow keys to resize it.
You can also enter **Left**, **Top** and **Size** in points (72 per inch).
Allow for your printer's margins. If you place a square on the first page
and there are no extra seal sheets, QRed automatically adds a small
navigation QR and verifier address. Leave blank space outside your square
for that instruction.

**The whole page is signed.** A square marks where the seal prints.
For example, if a check and its stub share a page, keep them together
for verification. The preview uses sample codes. QRed checks the actual
signed code during sealing.

### Fix a layout problem

If a placement fails, QRed opens the affected page with your settings
intact. Read the reason and adjust that page. For example, enlarge a
square if the modules are too small. If the evidence needs several codes,
choose automatic placement or separate seal pages. Use **Next problem**
to visit other flagged pages.

Choose **Retry** to seal again with your private key. For account sealing,
choose **Prepare sign-in again** and open a fresh provider link. QRed can
reuse compatible page preparation for this PDF. It signs the document
again and starts the download only after sealing succeeds.

## Check documents

Choose **Camera** or **File** under **Check document**. The file picker accepts
PDFs, photos, saved scan ZIPs, ISO mdoc files and single-card
`.smart-health-card` files. Use the main app for credentials. The standalone
verifier links there without transferring your file. Select the file again
in the main app.

For a local seal, obtain the issuer’s public key independently through a
trusted channel. In the app or standalone verifier, expand **Optional:
issuer public key** and choose **Open issuer public key file**. QRed checks
the key against the signature algorithm automatically. For ML-DSA, use
`qred-ml-dsa-44-public-key.txt` or `qred-ml-dsa-65-public-key.txt` as
appropriate. Collect all QR pieces before relying on the result. Account
seals use bundled authority keys. Unknown authorities remain unverified.

An unchanged PDF with a valid final-file receipt, complete authenticated
ordered records and appropriate trust can finish as **Exact PDF verified**
without OCR. The result shows **Signer information** directly, with no extra
review step. The preview shows the page count and lists original pages and
seal sheets separately only when QRed added sheets. Opening a replacement
PDF starts a fresh check with the selected trust settings. Replacing the file,
changing trust or cancelling the check clears the previous file proof.
Reopening the same selected key file keeps your recorded review decisions.
Opening a public key rechecks a scanned PDF and keeps the paper available
for comparison with an mdoc. If QRed could not read the file, open a
readable PDF to start again. Other PDFs and photos use comparison. A missing
receipt does not by itself establish tampering. See [final PDF receipts](FINAL_PDF_RECEIPTS.md).

### Look up a public key

QRed checks available keys first. When a local seal needs a public key,
you can look it up in the app or standalone verifier. If the seal has no
identifier, enter a DID supplied through a trusted channel. For Ed25519,
**Issuer DID or account** also accepts `github:Example` or `gitlab:Example`.
A short signing key ID alone cannot tell QRed where to look.
The main app can also offer DID lookup for supported
W3C birth certificates and license barcodes. If a barcode already supplied
a working key, expand **Signing key · Check online** to see whether the
claimed issuer publishes that same key.

1. Check the displayed identifier and destination against a source you
   already trust. Anyone can print a seal that points to their own website.
2. Choose **Look up key** to contact the displayed host once. For `did:web`,
   your browser contacts the domain in the identifier. For cheqd, it asks
   `resolver.cheqd.net` for that mainnet identifier. For GitHub or GitLab,
   it sends the username to `api.github.com` or `gitlab.com`, respectively,
   to retrieve public keys. The host sees your IP address, the requested
   identifier or path and the time of your request.
   This could reveal which issuer or document you are checking. Your files,
   photos and text stay on the device. Choose **Continue offline** to skip
   the request. You can still open a local public key file for a QRed seal.
3. Read the source shown with a successful signature match. A GitHub or
   GitLab match tells you which account currently lists the signing key.
   Usernames can change or be reassigned. For a W3C
   barcode, expand **Signing key** to see which published key matched.
   Confirm separately who controls the identifier and whether the signer
   may issue the document. A lookup can fail if several keys match, the
   key changed, the network is unavailable or the site blocks browser
   requests. Never rely on a failed signature.

The [lookup guide](EXTERNAL_KEYS.md) lists supported identifier and key
formats. A lookup applies only to this check. Saving a key is optional.

### Remember a signing key

1. Open a QRed seal and check it with a public key file or an approved online lookup.
2. In **Signer information**, independently confirm the key with the signer.
   Select **Remember this signing key**, enter a label and select **Save key**.
3. A later check in this browser can verify signatures from that key offline,
   even without an issuer identifier. **Your label** is your own note.
   **Recheck key online** lets you inspect the destination before approving a
   fresh request. If the seal has no identifier, enter one independently.

A previously saved key can still verify signatures after the publisher removes it.
Confirm the signer’s current authority separately. A key file you explicitly
open takes precedence. This option applies to native local-key signatures.
Account seals, W3C credentials, SMART Health Cards and mdocs keep their own checks.

Anyone using this browser profile can read or edit the list. Choose a
non-sensitive label. **Finish & clear** leaves saved keys in place.
Use **Rename** or **Forget** beside a key or open **About QRed → Remembered
signing keys** to manage the list. Confirm **Forget key** to remove it.
Clearing site data removes the whole list.

### Organization and government domains

A verified `did:web` key or an eligible Google account seal can also show a
US government domain registration. QRed uses the installed CISA directory.
For an address under `wa.gov`, for example, the directory identifies the
registrant of `wa.gov`. Several agencies may use that domain. Confirm the
specific office and signer independently. QRed also shows an organization
when the exact domain has a single active Research Organization Registry
entry. For example, `dshs.wa.gov` can identify a specific department within
`wa.gov`. A directory entry does not establish employment or authority.
An unlisted domain has no effect on the signature check.

For bank websites, QRed shows the institution that reported the exact
host to FDIC BankFind, along with its FDIC certificate number and the
directory date. For example, a listing for `www.bank.example` applies only
to that hostname. QRed does not infer a match for `bank.example` or
`loans.bank.example`. Confirm the signer separately. A match cannot
verify a bank account, a payment or a bank's involvement in the document.

### Check a SMART Health Card

Use **Camera** to scan the QR or **File** to open a photo, a single-page PDF
with the code, or a `.smart-health-card` file containing one credential.
Use the main QRed app. If a card has several numbered codes, choose
**Scan next code** or **Choose next file** to collect the rest in any order.
Finish one card before checking the next.

The signature result identifies the issuer address signed into the card
and the organization listed for that address in the VCI Directory.
Several addresses can share a signing key. Check the directory date and
the date the keys were last retrieved. **Historical key** means the entry
was retained from an earlier collection. The key may have changed since.
An unknown issuer or missing key leaves the signature unchecked.

If a listed issuer changed keys, QRed may offer **Look up key**. Check the
displayed address first. Approval sends one request for the issuer's public
keys. The site sees your IP address and request time and may infer that you
are checking a health card. The card, its key identifier and patient details
stay on your device. Choose **Continue offline** to decline. Cancelling
cannot retract a request already sent. Reopen the card to try again.

A successful online check identifies the website that supplied the key.
The offline VCI entry for this issuer did not include the key.
Unknown issuers, historical entries and signature failures get no lookup.

Open **Signed fields** to compare selected values from a verified card.
The check cannot establish that the person presenting it is the subject,
confirm medical facts or establish live revocation status. QRed checks
available revocation entries in the installed copy. Choose **Finish & clear** after checking a card. The original
file or camera image may still exist on your device.

**About QRed → Offline sources** shows each source, release dates, file
digests and links for independent inspection. Links can lead to newer
files than a previously prepared offline copy.

### Check an ISO mdoc file

Choose **File** and select a binary `.mdoc` or `.cbor` file. QRed accepts
issuer-signed data (`IssuerSigned`) or a saved response containing one document
(`DeviceResponse`). It checks the signature, dates and disclosed fields locally.
A saved file can contain sensitive information, including a portrait.

Open **Disclosed fields** to read the values. If the issuer disclosed a portrait,
QRed checks its bytes against the digest covered by the issuer's signature.
The review shows the portrait's byte count. It does not display the image,
compare faces or check liveness.

Check the issuer trust result separately. Anyone can create a signing certificate.
QRed recognizes an issuer only when the issuing authority, document type and
disclosed namespaces match the verifier’s trust configuration. The check uses
your device clock. For supported US mobile driver’s licenses, a match can show
**Universal Verify**, its list version, publication date, the date QRed checked
that copy for inclusion and the recorded certificate source. A certificate published directly by
Colorado, Georgia, Illinois, Ohio or Puerto Rico shows the issuing jurisdiction and
its publication month when available. No lookup is sent.
**Issuer authority unknown** can mean the issuer or the disclosed fields fall
outside the supported set, even when the signature checks out.

Open **About QRed → Offline sources → Offline issuer list for mobile licenses** to inspect the
installed list’s dates and SHA-256 digest. The links there let you compare
it to the public files when online. An offline device keeps its copy until it
loads a newer QRed release. The dates describe the list, not the validity of
a specific license.
A copied file gives the same issuer signature result as the original. Holder
possession and the individual license’s status remain unchecked in a file import.

For a covered issuer, QRed checks the document signer certificate against
a signed list included with this release. A listed certificate blocks display
of the signed information, including a wallet age result. An unlisted signer
may have been revoked since publication. Check **About QRed → Offline sources
→ Mobile license signer revocations** for dates. Missing or outdated lists
leave current status unknown.

To compare paper, choose **Photograph paper** or **Choose page photo or PDF**.
Under **Open a document file**, choose **Open an mdoc and paper together**
to select the mdoc and a JPEG, PNG, WebP or PDF in one step.
If you opened an unsealed page first, choose **Compare this paper with an mdoc**.
Review one PDF page at a time. When you return to a page, QRed restores
your place and decisions if the signed fields, orientation, recognized text
and locations still agree. Rotating a page starts its review again.
Replacing the paper or clearing the check discards those decisions.
Check the signed value beside the independent
page reading, inspect flagged fields and record your decisions. A field can
agree even when the documents describe different records. Binary and compound
fields, including portraits, stay outside the text review. Prepare offline
checking before disconnecting if you will need OCR. **Finish & clear** releases
the credential, paper and review decisions.

### Check age 18+ with a wallet

If **Check age 18+ with wallet** appears on the home screen, choose it and
review the request in your wallet. QRed asks for the issuing authority's
yes/no age-over-18 field. This request does not ask for a name, date of
birth, portrait or licence number. Your wallet and browser must support
this presentation format.

Read **Age 18 or older** for the signed **Yes** or **No** answer.
The device check shows that the wallet controlled the credential's device key
for this request. Check the issuer trust result separately. The person using
the wallet has not undergone a separate identity or biometric check by QRed.

A proximity QR displayed by a wallet starts a different exchange and requires a
compatible proximity reader.

### Check a birth certificate QR

Choose **Camera** in the main app and include the entire certificate with
one clear QR code. Or choose **File** for a photo or single-page PDF.
If the code is too small to read, try **Individual seal** for a close-up.
With only the QR in view, you will need to compare the paper yourself.

1. Read the signature result. QRed can use a key inside the QR or one from
   the signed issuer list. For an unknown issuer, you may also be able to
   [look up a public key](#look-up-a-public-key). Anyone can create a key.
   QRed withholds signed fields until the signature passes.
2. Check the claimed issuer and its authority to issue birth certificates.
   A listed organization can still use an unauthorized key or have its
   authorization suspended or revoked. Check the list's update time.
   A key can expire after a document was signed. A date inside its former
   authorization period does not prove when the signature was made.
   If the list excludes a key for every date, contact the issuer even if
   the signature matches. A stale, expired or unavailable list cannot
   establish current authority.
   QRed's first list has no approved issuers. While online, the app checks for
   updates at startup and hourly, independently of scans.
   **Issuer list updated** shows when the authority signed the list.
   **List checked** shows the last successful check recorded for that
   copy, when available. **Issuer recognized in saved list** means the
   signature matches the listed key and the claimed signing date falls
   within the authorization period for that document type. A missed
   refresh does not invalidate the signature. Later changes may be missing.
   If you need current authorization, reconnect and reopen QRed. **Revocation status unavailable** refers to the
   individual certificate. Check with the issuing office if needed.
3. After the signature passes, QRed automatically reads the page on your
   device. When all fields match, **Review summary** opens automatically.
   The issuer may still be unconfirmed. Choose **View full page** to see the
   highlights, **Review all fields** to compare by eye, or **Check another
   document** to clear this check and return home.
   Otherwise review starts with the first flagged field. If **Signed value**
   shows 202**3**-10-05 and **Page reading** shows 202**2**-10-05, for
   example, inspect the year in the close-up. Choose **All page highlights**
   to see where QRed found values. A missing reading can mean QRed missed
   the text.
4. Compare the signed value with the actual print. Choose **No difference**,
   **Difference found** or **Can't tell**. **Review summary** shows your
   observations for this check. Expand **Signed fields** to see every value
   and its reading status. **Review all fields** includes OCR matches too.
   If QRed cannot read the page, compare one field at a time by eye.
5. Choose **Finish & clear** before checking another credential.

For a closer look at a YYYY-MM-DD date, choose **Check printed birth date**.
Tap two opposite corners around the date, then **Read selected date**.
Compare both readings with the paper. A separate photo supplied here could
be from a different document. The [fictional W3C example](../tests/fixtures/w3c-birth-certificate/example-1-qr.gif)
contains only a QR, so it is useful for trying the manual review.

This experimental reader supports [one birth certificate format](ARCHITECTURE.md#birth-certificate-qr).
It compares the displayed fields only. A matching value could appear in
the wrong place. QRed cannot issue credentials, authenticate the whole page
or tell whether someone copied a genuine QR onto another document.
Before disconnecting, use **Prepare offline checking** on the main page.

### Capture paper

For an appendix, scan the small navigation code with the phone camera, then
all large seals in QRed. Read the whole sheet or use **Individual seal** to
get closer. After bundle collection, photograph the originals.

Keep four page corners visible in good light on a contrasting background.
Turn the phone or the paper whichever way gives the clearest view. The guide
adjusts to the shape of the sheet after its edges settle. On short landscape
screens, look to the right of the preview for **Capture now**.

QRed uses printed QR orientation and a small local text reading to choose
which way up to show a photo. If it guesses wrong, choose **Rotate page**
in **Full page** to turn it clockwise and read it again. This resets review
decisions for that page. Sparse text and independently rotated codes can
make orientation ambiguous.

QRed prefers the main rear camera at 1× when available. Use flashlight,
flash or the phone-camera fallback when supported. Automatic capture waits
for sharp framing; **Capture now** overrides readiness, not verification.
The same retained photo supplies seal recovery and comparison. Still-photo
recovery has a 60-second budget with cancellation; OCR runs separately.
QRed can retry a faint seal using the parts it already read from this photo.
Check flagged text even when the signature is valid.
See [scanner acceptance](SCANNER_ACCEPTANCE.md).

If a scan fails in **Camera**, tap **Dismiss** to clear the message and
keep the camera open. Tap **Capture now** when you’re ready to retry.
**Close** exits the camera.

If you want a copy of the failed photo, choose **Save scan photo** before
dismissing the message. When available, this saves the original photo and
capture metadata as a ZIP. Reopen it with the file picker. The ZIP may
contain sensitive images. See [scan metadata](SCAN_PHOTO_METADATA.md).

### Review results

Check **Signer information** before page review or directly on an exact PDF
result. **Account attestation signed by QRed (qred.org)** means QRed
signed the account details and a fingerprint of the page. You still need
to check who signed and what the document says.

For each account, compare the full email address with one you already
trust for the expected signer. A familiar display name can be copied.
QRed does not independently verify mailbox control for Microsoft or Amazon.
Even a recognized address cannot establish someone's legal identity or
authority to sign.

When QRed asks **Do you recognize this email address?**, you can choose
**Yes**, **No** or **Not sure**. If you choose **No** or **Not sure**,
confirm the address with the signer using contact details you already trust.
Your answer stays on this device for this check only. QRed keeps it separate
from seal authentication, file verification and page review decisions.

For a local signature, the short key ID helps select a key. Confirm the
public key or the full lookup identifier through a trusted channel.

If the document needs page review, choose **Continue to page review**.
You can leave the email question unanswered. The **Review summary** shows
the signer again and lets you add or change your answer.

**Check the seal against the document** takes you through flagged sealed
wording and missing sealing-time readings across the available pages.
Then **Check for extra text or marks** takes you through possible additions,
including extra numbers. QRed may return to an earlier page for this step.

A seal may authenticate even when paper has changed. Independently read
wording is compared with signed evidence; inspect flagged, missing and
additional text. Text comparisons use **No difference**
when the original document agrees with the sealed text (including when OCR
invented text); **Difference found** for actual added, changed or missing
text or unexpected marks; and **Can’t tell** if you cannot decide.

**Possible extra text** means QRed read something in the photo that it could
not match to the sealed text. A logo or graphic can look like words. Distant
highlights get separate close-ups and answers when QRed can locate the words
individually. Check the highlighted area in each close-up.

For possible extra text and unclear lettering over artwork, QRed asks
**Does this look like part of the original document?** Choose **Looks original**, **Looks added**, or
**Can’t tell**. The choices retain their left-to-right order and green, red,
and neutral outlines. In the review summary, **Looks original** counts under
**No difference**, and **Looks added** counts under **Difference found**.
These are visual observations, not changes to the seal authentication result.

**QRed marking** asks you to inspect a code or the caption beside it. If
QRed shows **Standard caption**, compare “Verify at qred.org” with the
printed words, letter by letter. The standard caption is a printing guide.
It is separate from the signed document text. Choose **Can’t tell** if
you cannot read it. You can enlarge the close-up and turn off the highlight.

Original OCR observations can resolve ambiguity only after independent
recognition. Signed wording is never a recognition hint.

Choosing a review answer automatically opens the next reading in this order.
After the last reading, QRed opens the review summary. Clear the checked
**Automatically load next** box to stay on each reading instead. Use
**Previous** or your browser's **Back** button to revisit a reading; browser
**Forward** returns through the review too. Navigation preserves your answers.
Selecting an already selected answer clears it and keeps that reading open.

Optional **Text recognition details** appear below the full-page image and
retake controls. This section starts closed and shows the current
**Reading n of N**, updating as you navigate. Open it to see why the reading
was flagged, the raw OCR text and any rereads; these stay on your device.
Essential inspection guidance remains beside the image.

Use page navigation, zoom or retake to inspect fine print. A retake must
match the authenticated page before replacing a capture. Incomplete pages
remain unchecked; completed review without concerns does not authenticate
every visible mark. Lossy image references and blank evidence need visual
inspection. Check important numbers even if OCR has not flagged them.

## Offline and cleanup

While online, open **Prepare for offline checking**, select **Prepare offline
checking** and wait for **Offline text checking ready**. You can then reopen
the same page offline in this browser while its cached resources are available.
Prepare the main app and standalone verifier separately if you use both.
Keep the tab open to retain a document and its review decisions. Reloading
starts a new check. If the browser clears site data, prepare again online.
Account sealing and optional online key lookup require internet access. Offline copies cannot learn about
changed trust anchors until updated. Only public resources are cached.
**Finish & clear** releases temporary evidence and stops workers and the
camera. This is application-level cleanup, not forensic erasure.

See [security](https://qred.org/security.html) and [privacy](https://qred.org/privacy.html).
