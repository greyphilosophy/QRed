import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { rememberedKeyFor } from "../personal/rememberedKeys.js";
import { decodeSeal, verifyQRedSeals } from "../qredVerifier.js";
import { isPaperFile, useMdoc } from "../mdoc/useMdoc.js";
import { useHealthCard } from "../shc/useHealthCard.js";
import { isHealthCardScan, isMdocEngagement, isQRedEntryLink, isCredentialText } from "../qr/qrPayload.js";
import { useBirthCredential } from "../vc/useBirthCredential.js";
import { createVerificationSession } from "./verificationSession.js";
import { createPageTextChecks } from "./pageTextChecks.js";
import { createScanPhotoCollection } from "./scanPhotos.js";
import { createPdfFileCheck } from "./pdfFileCheck.js";

export function useSealVerification() {
  const [collection] = useState(createVerificationSession);
  const [textChecks] = useState(createPageTextChecks);
  const [scanning, setScanningState] = useState(false);
  const snapshot = useSyncExternalStore(collection.subscribe, collection.getSnapshot);
  const [publicKey, setPublicKeyState] = useState("");
  const publicKeyRef = useRef("");
  const keyOrigin = useRef("selected");
  const [defaultChecked, setDefaultChecked] = useState(false);
  const verifyPage = useCallback((seals, key) =>
    verifyQRedSeals(seals, key, undefined, { rememberedKeyFor, defaultKey: keyOrigin.current !== "selected", demoKeyOnly: keyOrigin.current === "demo" }), []);
  const [notice, setNotice] = useState("");
  const [hasActivity, setHasActivity] = useState(false);
  const [scanImages, setScanImages] = useState({ photos: [], notice: "" });
  const [photoCollection] = useState(() => createScanPhotoCollection(setScanImages));
  const captureEpoch = useRef(0);
  const [sourceEpoch, setSourceEpoch] = useState(0);
  const { credential, checkCredential, clearCredential } = useBirthCredential();
  const { healthCard, clearHealthCard, checkHealthCard } = useHealthCard();
  const [paperCandidate, setPaperCandidate] = useState(null);
  const { mdoc, clearMdoc, checkMdoc, attachPaper } = useMdoc();
  const resetPageChecks = useCallback(({ retainKey = false } = {}) => {
    captureEpoch.current += 1;
    setSourceEpoch(captureEpoch.current);
    textChecks.clear();
    photoCollection.clear();
    collection.reset({ retainKey });
  }, [textChecks, photoCollection, collection]);
  const beginNewDocument = useCallback(({ file } = {}) => {
    setPaperCandidate(isPaperFile(file) ? file : null);
    clearHealthCard({ keepParts: Boolean(file) });
    clearCredential();
    clearMdoc();
    resetPageChecks();
    setHasActivity(true); setNotice(""); setScanningState(false);
  }, [clearCredential, clearMdoc, clearHealthCard, resetPageChecks]);
  const acceptCredential = useCallback((text, frame) => {
    if (isHealthCardScan(text)) {
      setPaperCandidate(null);
      return checkHealthCard({ codes: text });
    }
    clearHealthCard();
    return checkCredential(text, frame);
  }, [checkHealthCard, clearHealthCard, checkCredential]);
  const [pdfFileCheck] = useState(() => createPdfFileCheck({ getPublicKey: () => publicKeyRef.current, verifyPage, getExternalKey: collection.getExternalKey,
    onBegin: beginNewDocument,
    onCancel: beginNewDocument,
    onReverify: () => resetPageChecks({ retainKey: true }),
    onCredential: (text, frame) => { void acceptCredential(text, frame); },
    onComplete: ({ seals, results, images }) => {
      clearHealthCard();
      photoCollection.adopt(images); photoCollection.bindResults(results);
      collection.acceptVerified(seals, results);
    },
  }));
  const openHealthCard = useCallback(file => {
    pdfFileCheck.clear();
    beginNewDocument();
    return checkHealthCard({ file });
  }, [pdfFileCheck, beginNewDocument, checkHealthCard]);
  const openMdoc = useCallback((file, paper) => {
    pdfFileCheck.clear();
    beginNewDocument();
    return checkMdoc(file, paper);
  }, [pdfFileCheck, beginNewDocument, checkMdoc]);
  const pdfCheck = useSyncExternalStore(pdfFileCheck.subscribe, pdfFileCheck.getSnapshot);
  const beginPhotoCheck = useCallback(file => {
    setPaperCandidate(isPaperFile(file) ? file : null);
    clearCredential(); clearMdoc(); clearHealthCard({ keepParts: true });
    if (pdfFileCheck.clear()) textChecks.clear();
  }, [pdfFileCheck, textChecks, clearCredential, clearMdoc, clearHealthCard]);
  const setScanning = useCallback(value => {
    if (value) beginPhotoCheck();
    setScanningState(value);
  }, [beginPhotoCheck]);
  const setPublicKey = useCallback((value, source = "selected") => {
    const next = typeof value === "function" ? value(publicKeyRef.current) : value;
    if (next === publicKeyRef.current && keyOrigin.current === source && !collection.getExternalKey()) return;
    collection.forgetExternalKey();
    keyOrigin.current = source;
    publicKeyRef.current = next; setPublicKeyState(next);
    if (pdfFileCheck.hasSource()) return pdfFileCheck.reverify();
    textChecks.clear();
    return collection.verify(next, verifyPage);
  }, [collection, pdfFileCheck, textChecks, verifyPage]);
  useEffect(() => photoCollection.bindResults(snapshot.results), [photoCollection, snapshot.results]);
  useEffect(() => () => { pdfFileCheck.dispose(); photoCollection.clear(); textChecks.dispose(); }, [pdfFileCheck, photoCollection, textChecks]);
  const clear = useCallback(() => {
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
    let cancelled = false;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 5000);
    fetch("/api/keys/default", { signal: controller.signal })
      .then((response) => response.ok ? response.json() : null)
      .then((keys) => {
        if (cancelled || controller.signal.aborted || publicKeyRef.current || !keys?.public_key) return;
        return setPublicKey(keys.public_key, keys.source === "worker-environment" ? "configured" : "demo");
      })
      .catch(() => {})
      .finally(() => { clearTimeout(timer); if (!cancelled) setDefaultChecked(true); });
    return () => { cancelled = true; controller.abort(); clearTimeout(timer); };
  }, [setPublicKey]);

  const addSeal = useCallback((text, frame, { replaceImage = false, originalPage = false, documentId, pdfPage = false } = {}) => {
    if (collection.getSnapshot().session !== snapshot.session || captureEpoch.current !== sourceEpoch) return;
    markActivity();
    const health = isHealthCardScan(text);
    const isCredential = health || isCredentialText(text);
    if (isCredential && collection.getSnapshot().seals.length) {
      setPaperCandidate(null);
      setNotice(`A ${health ? "SMART Health Card" : "W3C credential"} cannot be added to a QRed check. Finish and clear this check, then scan the credential again.`);
      return;
    }
    beginPhotoCheck();
    if (isCredential) {
      setNotice("");
      return acceptCredential(text, frame);
    }
    clearHealthCard();
    if (isMdocEngagement(text)) {
      setNotice("This QR code starts a nearby wallet connection. Use a compatible proximity reader, or choose File to check a saved mdoc.");
      return;
    }
    if (isQRedEntryLink(text)) {
      setNotice("That code opens qred.org. Scan the pale watermark to read the document seal.");
      return;
    }
    if (!decodeSeal(text)) {
      setNotice(`Unverified QR content: ${text}`);
      return;
    }
    setNotice("");
    const captured = photoCollection.capture(text, frame, { replace: replaceImage, originalPage, documentId, pdfPage });
    if (collection.add(text)) return Promise.all([captured, collection.verify(publicKeyRef.current, verifyPage)]);
    return captured;
  }, [photoCollection, collection, snapshot.session, sourceEpoch, markActivity, beginPhotoCheck, acceptCredential, clearHealthCard, verifyPage]);

  return { ...snapshot, publicKey, setPublicKey, notice, setNotice, addSeal, scanImages, credential, healthCard, openHealthCard, mdoc, openMdoc, attachPaper, paperCandidate,
    selectedKey: publicKey && keyOrigin.current === "selected",
    onKeyRemoved: () => {
      if (collection.getSnapshot().results !== snapshot.results) return;
      if (pdfFileCheck.hasSource()) return pdfFileCheck.reverify();
      textChecks.clear();
      return collection.verify(publicKeyRef.current, verifyPage);
    },
    onExternalKeys: defaultChecked ? (keys, plan, signal) => collection.useExternalKey(snapshot.results, keys, plan, signal, pdfFileCheck) : undefined,
    scanning, setScanning, textChecks, clear, hasActivity, markActivity, pdfFileCheck, pdfCheck, beginPhotoCheck, sourceEpoch,
    replacePhoto: (id, file) => {
      if (collection.getSnapshot().session === snapshot.session && captureEpoch.current === sourceEpoch) {
        beginPhotoCheck(); photoCollection.replacePage(id, file);
      }
    } };
}
