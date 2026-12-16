import { restricted } from "../restricted/profile.js";
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { localEvaluation } from "../localCrypto.js";
import { rememberedKeyFor } from "../personal/rememberedKeys.js";
import { decodeSeal, verifyQRedSeals } from "../qredVerifier.js";
import { isPaperFile } from "./fileTypes.js";
import { useMdoc } from "../mdoc/useMdoc.js";
import { useHealthCard } from "../shc/useHealthCard.js";
import { isHealthCardScan, isMdocEngagement, isQRedEntryLink, isCredentialText } from "../qr/qrPayload.js";
import { useBirthCredential } from "../vc/useBirthCredential.js";
import { createVerificationSession } from "./verificationSession.js";
import { createPageTextChecks } from "./pageTextChecks.js";
import { createScanPhotoCollection, MAX_SCAN_PHOTO_BYTES } from "./scanPhotos.js";
import { groupCredentials } from "./credentialBatch.js";
import { createPdfFileCheck } from "./pdfFileCheck.js";

export function useSealVerification() {
  const [collection] = useState(createVerificationSession);
  const [textChecks] = useState(createPageTextChecks);
  const [scanning, setScanningState] = useState(false);
  const snapshot = useSyncExternalStore(collection.subscribe, collection.getSnapshot);
  const { publicKey, keyOrigin } = snapshot;
  const [defaultChecked, setDefaultChecked] = useState(false);
  const verifyPage = useCallback((seals, key) => {
    if (restricted) return verifyQRedSeals(seals, key);
    const { keyOrigin } = collection.getSnapshot();
    return verifyQRedSeals(seals, key, undefined, { rememberedKeyFor, defaultKey: keyOrigin !== "selected", demoKeyOnly: keyOrigin === "demo" });
  }, [collection]);
  const [notice, setNotice] = useState("");
  const [hasActivity, setHasActivity] = useState(false);
  const [scanImages, setScanImages] = useState({ photos: [], notice: "" });
  const [photoCollection] = useState(() => createScanPhotoCollection(setScanImages));
  const captureEpoch = useRef(0);
  const [sourceEpoch, setSourceEpoch] = useState(0);
  const { credential, checkCredential, clearCredential } = useBirthCredential();
  const { healthCard, clearHealthCard, checkHealthCard } = useHealthCard();
  const [batch, setBatch] = useState(null);
  const [paperCandidate, setPaperCandidate] = useState(null);
  const { mdoc, clearMdoc, checkMdoc, prepareNearby, connectNearby, attachPaper } = useMdoc();
  const resetPageChecks = useCallback(({ retainKey = false } = {}) => {
    captureEpoch.current += 1;
    setSourceEpoch(captureEpoch.current);
    textChecks.clear();
    photoCollection.clear();
    collection.reset({ retainKey });
  }, [textChecks, photoCollection, collection]);
  const beginNewDocument = useCallback(({ file } = {}) => {
    setBatch(null);
    setPaperCandidate(isPaperFile(file) ? file : null);
    clearHealthCard({ keepParts: Boolean(file) });
    clearCredential();
    clearMdoc();
    resetPageChecks();
    setHasActivity(true); setNotice(""); setScanningState(false);
  }, [clearCredential, clearMdoc, clearHealthCard, resetPageChecks]);
  const unsupported = useCallback(() => {
    beginNewDocument();
    setNotice("This session checks local and account Ed25519 QRed seals. Other credential formats are unavailable.");
  }, [beginNewDocument]);
  const acceptCredential = useCallback((text, frame) => {
    if (restricted) return unsupported();
    if (isMdocEngagement(text)) {
      clearHealthCard();
      clearCredential();
      setPaperCandidate(null);
      return prepareNearby(text);
    }
    if (isHealthCardScan(text)) {
      setPaperCandidate(null);
      return checkHealthCard({ codes: text });
    }
    clearHealthCard();
    return checkCredential(text, frame);
  }, [checkHealthCard, clearHealthCard, checkCredential, clearCredential, prepareNearby, unsupported]);
  const [pdfFileCheck] = useState(() => createPdfFileCheck({ getPublicKey: collection.getPublicKey, verifyPage, getExternalKey: collection.getExternalKey,
    onBegin: beginNewDocument,
    onCancel: beginNewDocument,
    onReverify: () => resetPageChecks({ retainKey: true }),
    onCredentials: restricted ? undefined : value => { clearHealthCard(); setBatch(value); },
    onCredential: restricted ? undefined : (text, frame) => { void acceptCredential(text, frame); },
    onComplete: result => {
      clearHealthCard();
      collection.acceptPdf(result, photoCollection);
    },
  }));
  const openHealthCard = useCallback(file => {
    if (restricted) return unsupported();
    pdfFileCheck.clear();
    beginNewDocument();
    return checkHealthCard({ file });
  }, [pdfFileCheck, beginNewDocument, checkHealthCard, unsupported]);
  const openMdoc = useCallback((file, paper) => {
    if (restricted) return unsupported();
    pdfFileCheck.clear();
    beginNewDocument();
    return checkMdoc({ file, paper });
  }, [pdfFileCheck, beginNewDocument, checkMdoc, unsupported]);
  const pdfCheck = useSyncExternalStore(pdfFileCheck.subscribe, pdfFileCheck.getSnapshot);
  const beginPhotoCheck = useCallback(file => {
    setBatch(null);
    setPaperCandidate(isPaperFile(file) ? file : null);
    clearCredential(); clearMdoc(); clearHealthCard({ keepParts: true });
    if (pdfFileCheck.clear()) textChecks.clear();
  }, [pdfFileCheck, textChecks, clearCredential, clearMdoc, clearHealthCard]);
  const setScanning = useCallback(value => {
    if (value) beginPhotoCheck();
    setScanningState(value);
  }, [beginPhotoCheck]);
  const setPublicKey = useCallback((value, source) =>
    collection.selectKey(value, { source, pdfFileCheck, checks: textChecks, verifyPage }),
  [collection, pdfFileCheck, textChecks, verifyPage]);
  useEffect(() => photoCollection.bindResults(snapshot.results), [photoCollection, snapshot.results]);
  useEffect(() => () => { pdfFileCheck.dispose(); photoCollection.clear(); textChecks.dispose(); }, [pdfFileCheck, photoCollection, textChecks]);
  const clear = useCallback(() => {
    setBatch(null);
    clearCredential(); clearMdoc(); clearHealthCard(); pdfFileCheck.clear(); textChecks.clear(); photoCollection.clear(); collection.clear();
    setPaperCandidate(null); setHasActivity(false);
    setNotice("Check cleared. Camera off."); setScanning(false);
  }, [pdfFileCheck, textChecks, photoCollection, collection, setScanning, clearCredential, clearMdoc, clearHealthCard]);
  const markActivity = useCallback(() => {
    if (collection.getSnapshot().session === snapshot.session) setHasActivity(true);
  }, [collection, snapshot.session]);
  useEffect(() => {
    // Also clear a page restored from the back/forward cache.
    window.addEventListener("pagehide", clear);
    return () => window.removeEventListener("pagehide", clear);
  }, [clear]);

  useEffect(() => {
    if (localEvaluation) return;
    let cancelled = false;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 5000);
    fetch("/api/keys/default", { signal: controller.signal })
      .then((response) => response.ok ? response.json() : null)
      .then((keys) => {
        if (cancelled || controller.signal.aborted || collection.getPublicKey() || !keys?.public_key) return;
        return setPublicKey(keys.public_key, keys.source === "worker-environment" ? "configured" : "demo");
      })
      .catch(() => {})
      .finally(() => { clearTimeout(timer); if (!cancelled) setDefaultChecked(true); });
    return () => { cancelled = true; controller.abort(); clearTimeout(timer); };
  }, [setPublicKey, collection]);

  function openPhotoCredentials(texts, photo) {
    if (collection.getSnapshot().session !== snapshot.session || captureEpoch.current !== sourceEpoch) return;
    if (collection.getSnapshot().seals.length || photo.size > MAX_SCAN_PHOTO_BYTES) {
      setNotice("Finish and clear this check, then choose a separate photo up to 32 MiB.");
      return;
    }
    const entries = groupCredentials([[undefined, new Set(texts)]]);
    if (!entries) {
      setNotice("Cannot separate these codes safely. Scan one barcode at a time.");
      return;
    }
    clearHealthCard();
    setBatch({ id: "photo-" + sourceEpoch, entries, photo });
  }
  const addSeal = useCallback((text, frame, { replaceImage = false, originalPage = false, documentId, pdfPage = false } = {}) => {
    if (collection.getSnapshot().session !== snapshot.session || captureEpoch.current !== sourceEpoch) return;
    markActivity();
    const health = isHealthCardScan(text);
    const nearby = isMdocEngagement(text);
    const isCredential = nearby || health || isCredentialText(text);
    if (isCredential && collection.getSnapshot().seals.length) {
      setPaperCandidate(null);
      setNotice(`A ${health ? "SMART Health Card" : nearby ? "wallet QR" : "W3C credential"} cannot be added to a QRed check. Finish and clear this check, then scan the credential again.`);
      return;
    }
    beginPhotoCheck();
    if (isCredential) {
      setNotice("");
      return acceptCredential(text, frame);
    }
    clearHealthCard();
    if (isQRedEntryLink(text)) {
      setNotice("That code opens qred.org. Scan the pale watermark to read the document seal.");
      return;
    }
    if (!decodeSeal(text)) {
      setNotice(`Unverified QR content: ${text}`);
      return;
    }
    setNotice("");
    return collection.collect(text, frame, photoCollection, verifyPage, { replace: replaceImage, originalPage, documentId, pdfPage });
  }, [photoCollection, collection, snapshot.session, sourceEpoch, markActivity, beginPhotoCheck, acceptCredential, clearHealthCard, verifyPage]);

  return { ...snapshot, publicKey, setPublicKey, notice, setNotice, addSeal, scanImages, batch,
    openPhotoCredentials: restricted ? undefined : openPhotoCredentials, credential, healthCard, openHealthCard, mdoc, openMdoc, connectNearby, attachPaper, paperCandidate,
    selectedKey: publicKey && keyOrigin === "selected",
    onKeyRemoved: () => {
      if (collection.getSnapshot().results !== snapshot.results) return;
      if (pdfFileCheck.hasSource()) return pdfFileCheck.reverify();
      textChecks.clear();
      return collection.verify(collection.getPublicKey(), verifyPage);
    },
    onExternalKeys: !restricted && defaultChecked ? (keys, plan, signal) => collection.useExternalKey(snapshot.results, keys, plan, signal, pdfFileCheck) : undefined,
    scanning, setScanning, textChecks, clear, hasActivity, markActivity, pdfFileCheck, pdfCheck, beginPhotoCheck, sourceEpoch,
    replacePhoto: (id, file) => {
      if (collection.getSnapshot().session === snapshot.session && captureEpoch.current === sourceEpoch) {
        beginPhotoCheck(); photoCollection.replacePage(id, file);
      }
    } };
}
