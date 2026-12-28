# QRed user guide

Open [QRed](https://qred.org/) in your browser. You can verify documents without signing in.

| I want to… | Go to |
| --- | --- |
| Check a QRed seal | [Open a file](#check-documents) · [Capture paper](#capture-paper) · [Review results](#review-results) |
| Identify a signer | [Trust sources](#trust-sources) · [Look up a key](#look-up-a-public-key) · [Remember a key](#remember-a-signing-key) |
| Check a credential | [Birth certificate](#check-a-birth-certificate-qr) · [License barcode](#check-a-pdf417-license-barcode) · [Health card](#check-a-smart-health-card) · [Mobile license file](#check-an-iso-mdoc-file) · [Nearby wallet](#check-a-nearby-mobile-license) · [Wallet age check](#check-age-18-with-a-wallet) |
| Seal a PDF | [Choose a signing method](#seal-a-pdf) · [Edit pages](#edit-individual-pages) · [Fix placement](#fix-a-layout-problem) |
| Work without a connection | [Check offline readiness](#offline-and-cleanup) |

## Seal a PDF

Choose **Seal PDF**. Decide how to sign **before you select the file**.

- **Keep page fingerprints on this device.** Choose **Use a private key · offline**
  (screen reader label **Private key (offline)**). Stay in this mode.
- **Use an Ethereum account.** Choose [**Sign with wallet**](#ethereum-wallet-signing)
  first. Your public address and chain ID will appear in each seal.
- **Use an account.** If account signing is available, selecting the PDF
  starts sign-in preparation. QRed can receive page fingerprints before you
  choose a provider, even if you never sign in. Switching later cannot undo
  that disclosure. Repeated fingerprints can identify the same page data.

**Anyone with a compatible reader can read the seal.**

1. Select **Choose PDF** and open one file.
2. Keep the automatic [layout](#layouts) or [edit individual pages](#edit-individual-pages).
3. Sign with a [local key](#local-signing-keys), [wallet](#ethereum-wallet-signing) or [account](#account-signing).
4. Check the downloaded PDF, especially form values and paper size.

QRed stops if it cannot verify a form's appearance or needs missing fonts.
A layout that allows a footer on any page turns form fields into fixed page
content throughout the PDF. Other layouts keep supported fields editable.
Form behavior can vary by PDF viewer. Editing the output changes the file.

If the PDF tools fail to load after an update, save any unsaved key before
closing the original tab. While online, open [Seal PDF](https://qred.org/#/seal)
in a new tab. Select your signing method again before reopening the file.

### Ethereum wallet signing

Use a regular Ethereum account in MetaMask or a compatible browser wallet
that supports EIP-712 typed data. Smart contract approvals and remote
WalletConnect sessions are outside this workflow. Never enter a recovery
phrase or wallet private key in QRed.

1. Choose **Sign with wallet** before **Choose PDF**. This skips account
   sign-in preparation. If no wallet appears, enable your extension or open
   QRed in the wallet’s own browser and select this option again.
2. Select **Browser wallet**, then **Connect wallet**. Check the site in the
   wallet and grant access to the intended account. Confirm the full address
   and chain ID in QRed. Wallet names are self-reported.
3. Choose your PDF and layout. Select **Seal and save PDF**.
4. Review **Seal QRed document pages** for the whole document. After rendering,
   review **Sign the finished QRed PDF**. Both use **QRed Document Seal**.
   Decline unexpected requests. Neither action requires a transaction or gas.
5. Check the saved PDF. If you cancel, decline or switch accounts or networks,
   dismiss outstanding prompts, reconnect as needed and start a new attempt.

The wallet receives fingerprints, time, page counts and file size. It can
use its own network services. Anyone with a seal can link the address to
other documents and public transaction activity.

Recipients can check the file or a printed page offline after caching QRed.
No wallet, blockchain connection or key file is needed. Compare the **full**
address and chain ID with the expected signer through a trusted channel.
Anyone can issue a replacement using their own wallet. The check cannot
identify the owner, determine current authority or validate contract state.

### Local signing keys

Choose **Use a private key · offline** before opening the PDF.

- **Existing key.** Choose **Open private key file** or paste the full key.
  QRed detects the algorithm and derives the public key.
- **New key.** Select **New key algorithm**, then **Generate key pair**.
  Changing the selector alone keeps your current key.
- **Optional input.** Before generating, check **Add movement (optional)**.
  Drag, tap or focus the pad and press Space. Uncheck to discard. QRed uses
  the input locally for one attempt. The pad cannot replace secure browser
  randomness or measure key strength.

If you distrust the device, avoid creating or opening private keys on it.
QRed cannot check how an imported key was generated.

| Algorithm | When to use it |
| --- | --- |
| Ed25519 (default) | Smallest seals. Supports GitHub and GitLab publication. |
| ECDSA-P256 | Classical signing with a new key or an existing P-256 key. The same QR capacity as Ed25519. |
| ML-DSA-44 | Compact post-quantum option. A short page may fit one code. |
| ML-DSA-65 | Higher post-quantum security category. Always needs multiple codes. Use automatic placement or **Separate seal pages**. |
| FALCON-MRM-512 (experimental) | Smaller seals and a lower security target. Recovers up to 811 bytes. One large QR can hold up to 2,492 encoded evidence bytes for a single-page record. |
| FALCON-MRM-1024 (experimental) | Embeds up to 1,633 bytes in the signature. A single-page record can fit up to 2,086 encoded evidence bytes in one large QR code. |

Use either **FALCON-MRM** option only with a disposable key and a test PDF. Select it
under **Private key (offline)** → **New key algorithm**, then choose
**Generate key pair**. Selecting an algorithm leaves an existing key in use
until you generate or open another pair. Save the public key and share it
separately through a trusted channel. The recipient needs an updated reader
and that key to recover the signed evidence. Anyone with the public key can
read it. Some bytes can also be visible without the key. This format has no
NIST approval or independent security audit. Validated-provider builds and
isolated evaluations disable it.

Existing ML-DSA keys work across supported browsers. QRed uses the browser’s
built-in cryptography when available and includes an offline fallback.
If you see **Secure randomness is unavailable**, key creation or signing
stopped. Keep your existing key and retry in a supported browser. A failed
receipt signature prevents the PDF download. You can still verify with a
public key if the verifier is available.

If you see **ML-DSA is unavailable**, this installation requires a
[validated provider](COMPACT_SEALS_V3.md#require-a-validated-ml-dsa-provider).
It cannot sign or check ML-DSA records or authenticate the standard ML-DSA issuer list.

Keep your key. Generating a new one cannot resolve that restriction.

To reuse a new key, choose **Save private key** before leaving the page.
QRed cannot recover it. **Keep the unencrypted file secret.** Anyone with
it can sign as you.

1. Choose **Save public key**. Share only that file through a trusted channel.
   Keep older public keys for earlier seals.
2. For Ed25519 and ML-DSA, optionally add a [public key identifier](#add-a-public-key-identifier).
3. Choose **Seal and save PDF**. The same key signs the pages and the finished file.
4. To check the result on this device, choose **Use public key to verify**.
   Then open the saved PDF under **Check document → File**.

Use [QRed key files](COMPACT_SEALS_V3.md#local-key-files) up to 4 KiB.
Keep the prefixes intact. Ask recipients to update older verifiers for new
algorithms, ML-DSA hint packing or signed identifiers.
Even readers that support earlier ML-DSA seals need the update to read
packed signatures. Existing keys and seals still work with the updated reader.
See [QR capacity](COMPACT_SEALS_V3.md#multiple-qrs-for-one-page).

#### Bring your own key

Use a key dedicated to QRed. Keep production credentials, wallet keys and
keys for other protocols separate. Pick **Private key (offline)** before
opening a PDF. Use **Open private key file** and check **Signing with**
before sealing. The file determines the algorithm. Recipients choose
**Open issuer public key file** on either verifier. Confirm the public key
through a trusted channel. No online key lookup is available for these options.

| Algorithm | Signing file | Recipient file |
| --- | --- | --- |
| ECDSA-P256 | One unencrypted PKCS#8 PEM file headed `BEGIN PRIVATE KEY` | SPKI PEM headed `BEGIN PUBLIC KEY` |
| FALCON-MRM-512 | Dedicated 1,281-byte binary Falcon-512 test key | 897-byte binary Falcon-512 public key |
| FALCON-MRM-1024 | Dedicated 2,305-byte binary Falcon-1024 test key | 1,793-byte binary Falcon-1024 public key |

Use `.pem` for P-256, or `.falcon`, `.bin` or `.key` for Falcon. Falcon
private files can also use `.sk` and public files `.pk` or `.pub`. Encrypted
keys, certificates and SSH files are unsupported. QRed saves imported keys
in its own labeled text format. **Private exports are unencrypted.**
These local algorithms are unavailable in restricted and validated-provider builds.

#### Add a public key identifier

If you [publish a key](EXTERNAL_KEYS.md#publish-a-didweb-key), enter its
address in **Public key identifier (optional)**. Use a decentralized
identifier (DID) such as `did:web:records.example#signing`, a cheqd mainnet
DID or an eligible account below.

Anyone can read this identifier. Use one shared across documents. Leave out
private details. QRed signs it without contacting the source. Reopening the
same key keeps it, even with a different supported encoding. Replacing the
key clears it. To support older readers, leave it blank and supply it separately.

### Publish an Ed25519 key on GitHub or GitLab

1. Open or generate a dedicated Ed25519 key pair in QRed.
2. Choose **Save SSH public key**. Copy the entire `ssh-ed25519` line from
   `qred-ed25519.pub`. Never publish the private key.
3. In your SSH settings, add the line as a **Signing Key** on
   [GitHub](https://docs.github.com/en/authentication/connecting-to-github-with-ssh/adding-a-new-ssh-key-to-your-github-account)
   or for **Signing** on [GitLab](https://docs.gitlab.com/user/ssh/).
4. Enter `github:Example` or `gitlab:Example` in **Public key identifier (optional)**.
   Replace `Example` with your username without `@`.

Use **Save public key** for a file recipients can open in QRed.

### Account signing

Your browser sends page fingerprints to QRed to prepare each enabled
provider link. Refreshing links can repeat this step. QRed can recognize
repeated fingerprints. The providers do not receive them.

**Readers can see the provider, name, email and account identifier.**
QRed receives account and session details, the finished file's fingerprint,
its length and page counts. Your PDF and text stay on your device.
See [what each provider confirms](ACCOUNT_ATTESTATION.md#what-a-seal-attests).

1. Wait for the sign-in links. Text recognition can take time on the last page.
2. Open the Google, Microsoft or Amazon link. Keep the QRed app or tab
   with your PDF open.
3. After sign-in, QRed tries to close the sign-in window. If your PDF
   does not reappear, return to the window where you opened it.

   - **Installed app** — Choose QRed in your app switcher (Recent apps on Android).
   - **Browser** — Select the original QRed tab in your tab switcher.

4. Wait for the sealed PDF to download. Keep the original window open
   without reloading. Choose **Check sign-in status** if needed. If sign-in
   is still pending, finish it in the provider tab.

Sessions last five minutes from preparation. If yours expires, choose
**Prepare sign-in again**.

**If Android opens a second QRed window or shows `invalid_grant`**, leave
that page without reloading it. Go back to the tab or app holding the PDF.
Check sign-in status there before trying a fresh link. Older installs can
still open browser links. In Android’s app settings for QRed, turn off
**Open supported links** if available and retry with **Prepare sign-in again**.

### Layouts

The **Watermarks** layout keeps the original page size. If more space is needed, QRed
appends seal sheets for the whole document. Choose **Separate seal pages** to leave
all originals unmarked. Collect every code in the [bundle](DOCUMENT_BUNDLES_V5.md)
when checking it.

Footer layouts can change the paper size or shrink content. A layout
restricted to the original sheets stops if the evidence cannot fit.

**Print at 100% / Actual size.** Check the output dimensions and print a
test copy before distributing a batch. Scaling, photocopying, lighting and
dark artwork can affect [watermark readability](WATERMARK_READABILITY_REQUIREMENTS.md).
If a test scan fails, try separate seal pages.

### Edit individual pages

**The seal covers evidence from the whole page.** The square marks where
the code prints. Keep a check and its stub together if they share a page.

1. Choose **Edit page layouts** and select a thumbnail.
2. Choose **Seal on this page**. **Default** follows the document layout.
3. Check the preview. Choose **Apply layouts** to keep edits or **Cancel**
   to discard them. Choosing another PDF clears page overrides.

| Page choice | Effect |
| --- | --- |
| **Auto-positioned watermark** | QRed searches for a readable position. You choose an alternative if it fails. |
| **Place a pale watermark** | Place one pale square. Text or graphics can interfere. |
| **Place a visible QR** | Place one dark square on blank white space. Leave room for the clear border. |
| **Separate seal pages** | Leave this page unmarked. Extra sheets cover the whole document. |
| **Footer on larger paper** | Add three inches below the page at the original content size. |
| **Footer with smaller content** | Shrink the content to keep the original paper size. |

**Position a square.** Drag to move it. Pull a corner to resize it.
With keyboard focus, use arrows to move and Shift + arrows to resize.
**Left**, **Top** and **Size** use points (72 per inch). Leave printer
margins and space on page one for the navigation QR and verifier address
when there are no extra sheets.

**Check suggested boxes.** Choose **Use box** only if the space is meant
for a visible code. Choose **Ignore** to keep the layout.

The preview uses sample codes. A footer shows the minimum code count.
The actual signed evidence may need more space. ML-DSA-65 disables manual
squares and **Use box**. Choose **Edit** to replace existing squares.

### Fix a layout problem

QRed opens the affected page with your settings intact.

1. Read the reason. Enlarge a small square or switch to automatic placement
   or separate sheets if the page needs several codes.
2. Use **Next problem** to check the remaining pages.
3. Choose **Retry** for a private key. For an account, choose
   **Prepare sign-in again** and open the new link.

## Check documents

Under **Check document**, choose **Camera** to [capture paper](#capture-paper)
or **File** for a PDF, photo or saved scan ZIP. For credentials, use the
[main app](https://qred.org/). If the [standalone verifier](https://qred.org/verify.htm)
sends you there, select the file again. QRed does not transfer it.

QRed automatically checks Ed25519 signatures and SHA-256 document hashes
with the [Go Cryptographic Module](BROWSER_CRYPTO.md#restricted-session-in-the-app).
Account seals use the built-in authority key. No sign-in or mode switch is required.

For a local QRed seal, obtain the public key from a trusted source.
Never ask for the issuer’s private key.
In the document check, expand **Optional: issuer public key** and choose
**Open issuer public key file**. QRed detects the algorithm. If you lack
a key, you may be able to [look it up](#look-up-a-public-key).

| Result | What to do |
| --- | --- |
| **Exact sealed PDF — unchanged** | Check **Signer information**. The file matches the issued PDF. No text review is needed. |
| Valid seal on paper or a PDF without an exact match | [Compare the page](#review-results). A missing receipt alone does not prove tampering. |
| Missing pieces or unknown key | Collect all codes or confirm the key. Treat the result as incomplete until it verifies. |
| QRed seal verification unavailable | Save any work, reload QRed while online and try again. This message says nothing about whether the document changed. |
| Signature failed | Stop. Check the key with the issuer. Do not rely on the seal. |

Opening a replacement PDF starts a new check with your selected key.
Changing keys rechecks a readable PDF. Reopening the same selected key
keeps your review decisions. Replacing the file, changing trust or cancelling
clears the previous [exact-file result](FINAL_PDF_RECEIPTS.md#lifecycle-and-fallback).

### Capture paper

For separate seal sheets, the small navigation QR opens QRed. Scan **all**
large codes in QRed, one sheet at a time. Choose **Individual seal** for a
close-up. Once the bundle is complete, photograph the original pages.

1. Put the page on a contrasting background in good light. Keep all four
   corners visible. Turn the phone or paper for the clearest view.
2. Wait for sharp framing or choose **Capture now**. On a short landscape
   screen, look to the right. Use the flashlight, flash or phone camera
   if available.
3. If the image is sideways, choose **Full page → Rotate page**. QRed
   turns it clockwise and reads it again. This resets decisions for that page.

QRed prefers the main rear camera at 1×. It uses the same photo to recover
the seal and compare the page. [Seal recovery](SCANNER_ACCEPTANCE.md) can
take up to 60 seconds. You can cancel. Text recognition runs separately.

**If the scan fails**, choose **Save scan photo** before dismissing the
message if you need a copy. The [ZIP](SCAN_PHOTO_METADATA.md) can contain
sensitive images and capture details. Reopen it with **File**.
Choose **Dismiss** to retry with **Capture now** or **Close** to exit.

### Review results

**Check the signer first.** Open **Signer information**, including on an
exact PDF result. For a local signature, independently confirm the public
key or full lookup identifier. A short key ID cannot identify the signer.

For an account seal, compare the full email with an address you already
trust. A display name can be copied. QRed does not independently verify
Microsoft or Amazon mailbox control. If you answer **No** or **Not sure**,
contact the signer through a known channel. The answer is optional and
stays on this device for this check. You can change it in **Review summary**.

**Test certificate or example key** means the signature matched known test
material. Do not accept the document as genuine. QRed knows only some test
keys. Always check the issuer independently.

**Invisible text** can be a search aid on a scanned PDF. For **Possible
hidden PDF text**, compare **Embedded PDF text** with the picture at the
highlighted location. An overlay or an OCR error can explain the difference.
If the check is incomplete, inspect the original and confirm important
details with the issuer. Exact PDF verification still skips OCR.

**Save a review.** Choose **Download review report (JSON)** in **Review summary**
or on the exact PDF result. Save a separate report for each
credential or paper page you review. The file records check results, time,
counts and decisions, including any pending readings. It omits names,
document text, keys and images. This unsigned record cannot prove authenticity.
Keep it private. **Finish & clear** leaves downloaded files on your device.

**Check the paper.** A valid seal can remain on altered paper. Choose
**Continue to page review** when offered.

1. **Check the seal against the document** covers signed wording and
   missing readings recorded at sealing.
2. **Check for extra text or marks** looks for additions. QRed may return
   to an earlier page. Inspect every close-up. A logo can look like text.

| What you see | Text comparison | “Does this look like part of the original document?” |
| --- | --- | --- |
| Print agrees, even if text recognition made a mistake | **No difference** | **Looks original** |
| Changed, missing or extra content | **Difference found** | **Looks added** for an addition |
| Insufficient detail | **Can't tell** | **Can't tell** |

For **QRed marking**, inspect the code or caption. Compare **Standard caption**
with “Verify at qred.org” letter by letter. The caption is a printing guide
outside the signed document text. Zoom in or turn off the highlight if needed.

**Check important numbers even if QRed found no differences.** Blank areas
and fine details need visual inspection. Open **Text recognition details**
for the reason, readings and retries. QRed reads the image independently
before using signed observations to resolve uncertainty.

Each answer advances to the next reading, then the summary. Clear
**Automatically load next** if available to stay on the current reading.
Use **Previous**, browser **Back** or **Forward** to revisit answers.
Select the same answer again to clear it. A retake must match the
authenticated page before QRed replaces the photo.

The summary records **Looks original** under **No difference** and
**Looks added** under **Difference found**. Answers do not change signature
verification. Incomplete pages remain unchecked.

### Trust sources

Find the source named in the result. Check who controls the key and
whether the signer may issue this type of document. A valid signature
alone answers neither question.

| Source | How QRed checks it | What a match tells you |
| --- | --- | --- |
| [Local or remembered key](#remember-a-signing-key) | Offline, from a file or this browser | The key verifies the seal. A saved label is your own note. |
| Site's default key | Requested at startup, checked locally | Confirm who controls a configured key. The demo key proves no issuer identity. |
| [QRed account attestation](ACCOUNT_ATTESTATION.md#what-a-seal-attests) | Offline, with QRed's built-in key | QRed authenticated a Google, Microsoft or Amazon account. Check the full email address. |
| [Key in a W3C barcode](#read-the-issuer-result) | Offline, with a supported `did:key` | The signature covers the indicated fields. Anyone can supply a key. |
| [W3C credential status](#check-individual-credential-status) | Offline, signed public lists | The same issuer key reported revocation, suspension or an update as of the listed time. |
| [cheqd accreditation](#add-a-cheqd-accreditation) | Select online, reuse offline | A named source signed a statement about an issuer identifier and scope. Current authority remains unconfirmed. |
| [Independent deployment’s signed list](#read-the-issuer-result) | Only when configured by the operator | Checks issuer, key, credential type and dates. A saved match may describe past authority. |
| [`did:web` or cheqd](#look-up-a-public-key) | Online with approval | The domain or mainnet resolver published a matching key for a QRed seal or supported W3C credential. |
| [GitHub or GitLab](#look-up-a-public-key) | Online with approval, Ed25519 seals only | The account lists the key. Keys can be copied and usernames reassigned. |
| [VCI Directory](#check-a-smart-health-card) | Offline, signed directory | The issuer address and key match the snapshot. Several issuers can share a key. |
| [SMART Health Card issuer website](#check-a-smart-health-card) | Online with approval, for an eligible missing key | The site supplied the matching key. The directory supplied the issuer name. |
| [Universal Verify and issuing jurisdictions](#check-an-iso-mdoc-file) | Offline, selected mobile license certificates | A recognized authority certified the signing key for this credential type. |
| [Nearby wallet](#check-a-nearby-mobile-license) | QR and Bluetooth, local verification | The wallet proved control of the device key for this exchange. Check the issuer and paper separately. |
| [Wallet age check](#check-age-18-with-a-wallet) | Fresh wallet request, local verification | The wallet controlled the device key for this signed answer. Confirm issuer trust separately. |
| [Mobile license signer revocations](TRUSTED_ISSUERS.md#mobile-license-signer-revocations) | Offline, covered authorities only | A listed signing certificate blocks display. This check covers signer certificates only. |
| [CISA .gov registry](#organization-and-government-domains) | Offline, registered domain | Names the registrant. Several agencies may share it. |
| [Research Organization Registry](#organization-and-government-domains) | Offline, exact domain | Names a single active organization. Confirm employment separately. |
| [FDIC BankFind](#organization-and-government-domains) | Offline, exact website host | Names the bank that reported the host. It cannot confirm an account or payment. |

### Audit a source offline

Open **About QRed → Offline sources → Audit individual entries**. Choose
a source group. Search by issuer, host or identifier. For a mobile license
with several roots, match the full certificate SHA-256 in the result.
For a health card, match the issuer URL and key ID together.

Expand the entry to see who published it, what QRed uses it for, the
available dates and how to reproduce its fingerprint. **Save audit record**
exports that public entry and build revision as JSON. It excludes your
search, documents and local records.

Opening a publisher link contacts that site. Compare its copy using the
[entry audit procedure](TRUSTED_ISSUERS.md#audit-one-entry). If the source
changed or is unavailable, confirm the original publication before relying
on it. An excluded record or recovered key cannot confirm an issuer.

Choose **Offline registry index → Save registry index** to export the source
list for this copy, even offline. [Check its signature independently](DEPLOYMENT.md#verify-an-offline-release)
against the matching release. Keep the expected commit in a trusted place.
If a saved file fails its integrity check, reconnect and reload before using
it again. If you suspect device tampering, use another trusted device.
A [daily job](TRUSTED_ISSUERS.md#public-directories-in-the-verifier-release)
checks for changes. Reviewed directories and certificates arrive with app
releases. QRed.org has no W3C issuer list of its own.

### Look up a public key

QRed checks local keys first. For a seal without an identifier, enter a
DID you obtained independently. For Ed25519, **Issuer DID or account**
also accepts `github:Example` or `gitlab:Example`.

For eligible W3C barcodes with a missing key, QRed shows the lookup
directly. If a key already verifies the signature, open
**Signing key · Check online** to see whether the claimed issuer publishes it.

1. Confirm the identifier and destination independently. Even a plausible
   website can belong to the sender.
2. Choose **Continue offline** to decline or **Look up key** for one request.
   The host sees your IP address, request time and the identifier, path or
   username. A unique path can identify a document. Your files, photos and
   recognized text stay on your device.
3. Check the source beside the signature result. A missing or ambiguous key,
   a changed listing or a blocked request can prevent a match. Never rely on
   a failed signature.

The [lookup guide](EXTERNAL_KEYS.md#address-rules) lists destinations
and supported identifiers. A lookup lasts for this check only.

### Add a cheqd accreditation

Obtain the accreditor’s mainnet identifier (DID) or accreditation address
and key fingerprint from a source you trust. Anyone can publish on cheqd.

1. Open **About QRed → cheqd accreditations**. Enter the DID and choose
   **Find accreditations**, then select a record. You can also paste its
   [resource address](EXTERNAL_KEYS.md#cheqd-accreditations) directly.
2. Choose **Check accreditation**. The resolver sees the accreditor ID,
   resource address, your IP address and request time. Compare the fingerprint,
   issuer, document types and dates with what you expected.
3. Give the accreditor a local label. Choose **Save with issuer keys** to
   send the issuer ID to the resolver and save its public keys and the signed
   record on this device. Anyone sharing the profile can read or edit stored data.
4. On a matching document, choose **Use saved cheqd key offline**. Check
   the signature result and what the accreditor actually listed. Confirm
   current authorization separately. A saved record may be out of date.

**Finish & clear** keeps these records. Return to **cheqd accreditations**
to **Check again** or **Forget source**. For a changed accreditor key,
verify the new fingerprint independently before removing the old copy.

### Remember a signing key

Only save keys on a trusted browser profile. Anyone using it can read or
edit your labels.

1. Verify a local-key QRed seal with a public key file or approved lookup.
2. Confirm the key with the signer. Under **Signer information**, choose
   **Remember this signing key**.
3. Enter a non-sensitive label and choose **Save key**.

Later checks can verify a seal offline, even without an identifier. A key
file you open takes priority. **Your label** is personal. The publisher
may have removed the key. Choose **Recheck key online** to review the
destination before deciding whether to contact it.

**Finish & clear** keeps saved keys. Use **Rename** or **Forget** beside
the key or in **About → Remembered signing keys**. Confirm **Forget key**
to remove it. Clearing site data removes the list. Account seals and
other credentials use their own checks.

### Organization and government domains

A verified `did:web` key or eligible Google account seal may also show
a [directory match](#trust-sources). For example, CISA can identify the
registrant of `wa.gov` while an exact match for `dshs.wa.gov` can identify
a particular department.

FDIC BankFind shows the bank, certificate number and directory date.
A listing for `www.bank.example` covers neither `bank.example` nor
`loans.bank.example`. No directory match proves the organization issued
the document. An unlisted domain leaves the signature result unchanged.

## Check credentials

Use [QRed's main app](https://qred.org/). For a barcode, choose **Camera**
or **File** for a photo or PDF. Frame one barcode per live camera scan.

For a photo or PDF with several credentials, use **Next credential** and **Previous credential**. Check the PDF page number and review each result. A signature
covers only its own credential. The same code on different pages gets a
separate comparison. If an expected code is missing, scan it individually.
QRed prioritizes its own seal and receipt when present. Choose **Finish & clear** when done.

### Check a SMART Health Card

1. Scan the QR or open a `.smart-health-card` file with one credential.
   For numbered codes, choose **Scan next code** or **Choose next file**.
   Collect all parts in any order.
2. Compare the signed issuer address with the VCI Directory name. Check
   the directory and retrieval dates. **Historical key** means the key
   came from an earlier collection.
3. Open **Signed fields** to inspect the verified values. Confirm separately
   whose card it is. The signature cannot establish medical facts or live
   revocation status.

**Missing key.** If the card names a key missing from an eligible issuer's
directory entry, QRed may offer **Look up key**. Review the address first.
The issuer can see your IP address and time and may infer a health card
check. The card, key identifier and patient data stay on your device.

Choose **Continue offline** to decline. Cancelling cannot recall a sent
request. Reopen the card to retry. Unknown issuers, historical entries and
failed signatures get no lookup. See [eligibility rules](EXTERNAL_KEYS.md#smart-health-card-issuer-keys).

### Check an ISO mdoc file

1. Choose **File** and open a binary `.mdoc` or `.cbor` file. QRed accepts
   issuer-signed data (`IssuerSigned`) or a saved `DeviceResponse` with one document.
2. Check the signature, dates and issuer result. QRed uses your device clock.
   **Issuer authority unknown** can mean the authority, document type or
   disclosed fields fall outside the supported set.
3. Open **Disclosed fields**. For a portrait, QRed checks the signed digest
   and shows the byte count. It does not display the face or test liveness.

A copied file can pass the same checks. It cannot prove holder possession
or the current validity of a license.

#### Mobile license coverage

| Source | Selected US issuers in this release |
| --- | --- |
| Universal Verify | Arizona, Arkansas, California, Georgia, Hawaii, North Dakota, Oklahoma, Virginia, West Virginia |
| Direct publications | Colorado, Georgia, Illinois, Montana, New Mexico, Ohio, Puerto Rico |

QRed counts a certificate once across sources. It uses [installed certificates](TRUSTED_ISSUERS.md#mdoc-authority-certificates)
without contacting publishers or using AAMVA's Digital Trust Service.
Check the source and available publication dates in the result.
Coverage can vary by credential version. Illinois and Montana publication
changes are reviewed manually. The cached certificate works offline between reviews.

Under **About → Offline sources**, check **Offline issuer list for mobile licenses**
and **Mobile license signer revocations**. A listed signer certificate blocks
disclosure, including wallet age results. A signer may have been revoked since
publication. Missing or overdue lists leave current status unknown. For
example, this release has an Illinois issuer certificate but no Illinois
signer revocation list. Arkansas has separate Apple, Google, IDEMIA and
Samsung lists. Check the update deadline for the matching wallet. The
initial four lists were already overdue when added.

#### Compare with paper

- **Credential first.** Choose **Photograph paper** or **Choose page photo or PDF**.
- **Paper first.** For an unsealed page, choose **Compare this paper with an mdoc**.
- **Both together.** Under **Open a document file**, choose **Open an mdoc and
  paper together**. Select the mdoc and a JPEG, PNG, WebP or PDF.

Compare each signed value with the print. Matching fields alone cannot link
two records. Text review skips binary and compound fields such as portraits.
Review one PDF page at a time. QRed restores decisions when the fields,
orientation, readings and locations still match. Rotation restarts that page.
Replacing the paper or clearing the check discards decisions.

### Check a nearby mobile license

This experimental check needs Web Bluetooth and a second device with a
compatible mobile driver’s license wallet. Turn on Bluetooth on both devices.

1. Ask the holder to show a fresh sharing QR in their wallet.
2. Choose **Camera**. Frame the QR and choose **Capture now**.
3. QRed selects all 28 supported document fields, including the address,
   birth date, portrait and signature. Open **Review requested fields**
   to remove any you do not need.
4. Choose **Connect to wallet**. Select the nearby wallet in the browser
   dialog. The holder reviews the request on their phone.
5. Check issuer recognition and how many fields the wallet shared.
   The device proof cannot identify the person holding the phone.
   **Not provided** lists fields QRed could not check. The wallet may
   leave out a field without giving a reason.
6. Under **Disclosed fields**, compare any portrait, signature and driving
   details by eye. An unavailable image preview leaves that comparison open.
7. Choose **Photograph paper** or **Choose page photo or PDF**. Review the
   printed text against the shared values. Even a complete text match
   cannot authenticate the paper.
8. Choose **Finish & clear** when done.

QRed processes the response locally and requests no retention. If the wallet
shares no fields, scan a fresh QR and try a smaller request.
The [Bluetooth profile](ARCHITECTURE.md#nearby-mobile-license) requires a
wallet that advertises its service. If the browser or wallet is incompatible,
a [saved file](#check-an-iso-mdoc-file) can still provide issuer evidence
without live device proof.

### Check age 18+ with a wallet

On supported browsers, use a mobile driver’s license in your wallet.
Starting a wallet check clears your current document check.

1. Open **About → Wallet age check (experimental)**.
2. Choose **Check age 18+ with wallet**.
3. Review the request in your wallet. QRed requests only the signed age
   answer. It does not ask for a name, birth date, portrait or license number.
4. Read **Age 18 or older** and check issuer recognition separately. The
   device proof applies to this request. It cannot identify the person
   holding the device.

### Read the issuer result

For **W3C barcodes**, check the signature
and the issuer separately. QRed withholds signed fields until the signature
passes. For a missing key, you may be able to [look it up](#look-up-a-public-key).

| Result | Meaning and next step |
| --- | --- |
| **Issuer recognized** | The deployment’s signed list confirms the issuer and key for this document type. Check individual document status separately. |
| **Issuer recognized in saved list** | The listed key verified the signature. The claimed signing date falls within its authorization period. Reconnect and reopen QRed to check current authority. |
| **Issuer authority unconfirmed** | Read the reason. An issuer may be absent, suspended or revoked, or the key or document type may be outside its authorization. Confirm with the issuing office. |
| **Revocation status unavailable** | QRed cannot tell whether this individual credential was revoked. Ask the issuing office. |

A claimed date cannot establish when a signature was made. Contact the
issuer if the list excludes the key for every date, even if the signature passes.

QRed.org reports issuer authority as unconfirmed for W3C barcodes.
An independent deployment may check its own [signed list](TRUSTED_ISSUERS.md#synchronization-and-decisions)
at startup and hourly while online. **Issuer list updated** is the list's signing time.
**List checked** is the last successful check for that copy, when known.
A missed refresh leaves the signature intact. A stale, expired or unavailable
list cannot confirm current authority.

### Check individual credential status

When you open QRed online, it automatically saves the configured public
lists from this site. A scan never contacts the issuer. QRed.org currently
covers **California DMV series 1, revocation list 39**. Other partitions
may show status unavailable even when the card signature checks out.

Open **About QRed → Offline sources → W3C credential status lists** to
check saved dates before going offline. **Refresh status lists** checks
this site again. QRed.org requests updates at 4:20 a.m. Pacific daily.
A list may expire before the next update. A closed app catches up when
you next open it online.

To import a signed list yourself, follow these steps.

1. Obtain the issuer's current [signed public status list](TRUSTED_ISSUERS.md#w3c-credential-status).
   In **About QRed → Offline sources → W3C credential status lists**, choose
   **Save a signed status list**. Select the JSON list only. Keep private keys
   and personal documents out of this file.
2. Check the issuer, list and update date. Repeat for each list you need.
   Import newer copies before going offline.
3. Scan a supported W3C barcode. Read **Individual credential** alongside
   the signature and issuer. A scan never sends a status request.

Do not accept a revoked or suspended credential. **Newer version issued**
means the issuer reports an update. The older copy may still be valid.
An unset bit describes only that list at the time shown. If a list is
missing, too old or cannot be checked, confirm status with the issuer.
Printed text can still differ from the signed information.

**Finish & clear** keeps signed lists. Choose **Forget list** to remove a
copy and its update history. Use **Remove damaged status data** only if you
can replace all saved lists. Configured lists can return on the next sync.

### Check a PDF417 license barcode

Scan the stacked barcode on the back of the card. Keep the front handy.
California cards issued from September 29, 2025 require a digital signature.
Check the expiration date and [revocation result](#check-individual-credential-status)
even when the signature matches the saved DMV key. A card check cannot
establish current driving privileges.

On supported New York, Virginia and North Carolina cards, **Issuer authority
unconfirmed** means the signature matches a publicly recovered key. The DMV
has not confirmed that key to QRed. Open **Signature evidence** for its
source and fingerprint. A copied barcode can still pass.

For **AAMVA signature unchecked**, no signer is configured for this issuer
number. If you have the issuing authority’s public root and barcode signer
certificates, use **Check with two public certificates**. Select both PEM or
DER files together. Keep private keys out of the selection. The check runs
locally and leaves issuer authority unconfirmed. If the check fails or the
files are unavailable, confirm the card directly with the issuer.

| Result | Next step |
| --- | --- |
| **License barcode read** with no supported signature | Select **Compare with front of card** to take a picture, or **Choose front photo or PDF**. QRed compares supported barcode fields on your device. |
| **Signature coverage** | [Check the issuer result](#read-the-issuer-result). Use **Photograph paper** or choose a front image under **Compare with paper**. Only signed fields count. Expand **Outside signature coverage** to see the rest. |

Check flagged readings against the actual card. Select **Can't tell** if
you cannot read or find a field. Use **Review all fields** to inspect OCR
matches too. **Finish & clear** ends the check.

For an unsigned barcode, **Document consistency** describes agreement
between the two sides. **Issuer authenticity** stays **Unverified** even
when all compared fields match. Both sides could have changed together.
Neither check establishes current license validity.

### Check a printed license signing key

For a local check of a compatible older signed barcode, open **About QRed**
and expand **Check a printed license signing key**. Use three different
cards with separate license numbers from the same issuer, with permission.

1. If you have the issuer’s independently verified SHA-256 fingerprint of
   the compressed P-256 public key, enter it before selecting any photos.
2. Choose one clear barcode photo per card in order. The first two find a
   possible key. The third checks it. A conflicting fingerprint or an
   inconsistent set discards the candidate.
3. Compare the issuer number, signature field and fingerprint with the
   issuer’s records. Three matching signatures alone leave issuer authority
   unconfirmed. The result cannot change how QRed verifies a card.
4. Select **Clear key check** or close the panel to discard the result.
   Your original photos remain on your device.

### Compare printed field names

Capture the whole page. QRed reads the print on your device. It can match
`familyName` to **Family Name**, **Surname** or **Last Name**. On a recognized
birth certificate layout, QRed can use section headings to distinguish a
child’s **Name** from each parent’s **Name**.

On an unfamiliar layout, QRed still checks field names and common labels.
If a value appears in several places, check the highlighted location. A
witness may share a surname with the person named on the document.
Use **Can't tell** when you cannot identify the right field.

QRed can also read [some other signed text credentials](ARCHITECTURE.md#other-text-credentials).
For these credentials, **Signed fields** lists every text field, including
those QRed could not locate on the page.
An unsupported barcode, signature or vocabulary may prevent comparison.

### Check a birth certificate QR

1. Capture the whole certificate with one clear QR or PDF417 barcode.
   Try **Individual seal** for a close-up. With only the code in view,
   compare the paper yourself.
2. [Check the issuer result](#read-the-issuer-result). A valid signature
   alone cannot establish authority to issue birth certificates.
3. Compare **Signed value** with the print. If **Page reading** shows
   202**2**-10-05 for a signed 202**3**-10-05, inspect the year in the
   close-up. Choose **All page highlights** to locate readings.
4. Choose **No difference**, **Difference found** or **Can't tell**.
   If text recognition fails, check the fields by eye.

If all readings match, QRed opens **Review summary** directly. The issuer
can still be unconfirmed. Use **Signed fields**, **View full page** or
**Review all fields** to inspect matches. Check the location of each value.
A copied barcode or a value elsewhere on the page can mislead you.

For a YYYY-MM-DD date, choose **Check printed birth date**. Tap opposite
corners of the date, then **Read selected date**. Confirm that any separate
photo shows the same certificate.

QRed reads [short-form birth certificates](ARCHITECTURE.md#birth-certificate-qr)
that use Vital Records `v1rc1` or `v1rc4`. For `v1rc4`, check the certificate
number, registration date and certification date when shown. Compare sex
and gender separately. If a label is missing or unclear, check the original
by eye. The date comparison covers the day only.

For a barcode using the [QRed birth record extension](NAPHSIS.md#birth-record-field-mapping),
check the number of included record items. Open **Signed fields** to see
the actual values. One item can have multiple readings, such as the birth
city, county and state. Check the issuing state separately. For each numbered
parent, compare the printed label, current surname, surname at birth, maiden
name and birthplace against that parent's section.

**Deceased** and **Amended** describe the signed record at issuance.
**Unknown** means the barcode omitted the indicator. A **No** cannot tell
you whether the record changed later. Check the issuer and revocation
results separately. If the page and the record disagree or a reading is
unclear, confirm the record with the issuing office.

QRed cannot issue certificates or authenticate the whole page. Try the
[fictional QR](../tests/fixtures/w3c-birth-certificate/example-1-qr.gif)
for manual review.

## Offline and cleanup

When you first open QRed online, your browser saves both verifiers and their
public files automatically. It repeats this when it installs an update.
To confirm the download finished or restore missing files, use either option.

- **Home screen.** Open **About → Can I use it offline?** Choose
  **Prepare for offline checking**.
- **Document checker or [standalone verifier](https://qred.org/verify.htm).**
  Expand **Prepare for offline checking** and choose **Prepare offline checking**.

If you run this check, wait for **Offline text checking ready** before
disconnecting. Reopen QRed in the same browser. You need the relevant trust
keys for offline verification. Offline lists may be older than the linked public files.
Account signing and external key lookup require a connection.

Keep the tab open to retain your review. Reloading starts a new check.
**Finish & clear** stops the camera and workers and releases temporary
evidence. Cached public files, [remembered keys](#remember-a-signing-key)
and copies saved on your device remain.

[Security](https://qred.org/security) · [Privacy](https://qred.org/privacy)
