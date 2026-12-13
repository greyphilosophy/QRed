import { useCallback, useEffect, useRef, useState } from "react";
import { MAX_MDOC_BYTES, verifyMdoc } from "./verify.js";
import { requestMdocAgeProof } from "./wallet.js";
import { requestNearbyLicense, supportsNearbyWallet } from "./bluetooth.js";
import { readEngagement } from "./proximity.js";
import { RevokedSignerError } from "./signerRevocation.js";

function failureState(error, fromWallet, nearby) {
  if (error instanceof RevokedSignerError) return { state: "revoked", revocation: error.revocation };
  if (fromWallet && ["AbortError", "NotAllowedError", "NotFoundError"].includes(error?.name)) return { state: "cancelled" };
  if (nearby && ["SecurityError", "NetworkError", "NotSupportedError"].includes(error?.name)) return { state: "connection" };
  const code = error?.code;
  const known = ["signature", "digest", "validity", "device", "timeout", "session", "packet", "disconnected",
    "disclosure", "unsupported-browser"];
  return { state: known.includes(code) ? code : "failed" };
}

export function useMdoc() {
  const [mdoc, setMdoc] = useState(null);
  const current = useRef(null);
  const clearMdoc = useCallback(() => {
    current.current?.abort();
    current.current = null;
    setMdoc(null);
  }, []);
  useEffect(() => () => current.current?.abort(), []);

  const prepareNearby = useCallback(async uri => {
    current.current?.abort();
    const check = new AbortController();
    current.current = check;
    setMdoc({ state: "reading", nearby: true });
    try {
      const engagement = await readEngagement(uri);
      if (!check.signal.aborted) setMdoc(supportsNearbyWallet()
        ? { state: "ready", nearby: true, engagement } : { state: "unsupported-browser" });
    } catch (error) {
      if (!check.signal.aborted) setMdoc({ state: error?.code === "unsupported-ble" ? error.code : "bad-qr" });
    } finally {
      if (current.current === check) current.current = null;
    }
  }, []);

  const checkMdoc = useCallback(async ({ file, paper = null, engagement, selection }) => {
    current.current?.abort();
    const check = new AbortController();
    current.current = check;
    const fromWallet = !file, nearby = Boolean(engagement);
    const onStage = stage => {
      if (!check.signal.aborted) setMdoc({ state: "checking", fromWallet, nearby, stage });
    };
    onStage("choosing");
    try {
      if (file && file.size > MAX_MDOC_BYTES) {
        setMdoc({ state: "too-large" });
        return;
      }
      let result;
      if (fromWallet) {
        result = nearby ? await requestNearbyLicense(engagement, selection, { signal: check.signal, onStage })
          : await requestMdocAgeProof({ signal: check.signal });
        if (result.deviceAuthenticated !== true) throw new Error("Unverified wallet response");
      } else {
        const bytes = new Uint8Array(await file.arrayBuffer());
        if (check.signal.aborted) return;
        result = await verifyMdoc(bytes);
      }
      if (!check.signal.aborted) setMdoc({ state: "verified", result, fromWallet, nearby, paper, paperRevision: 0, checkedAt: new Date().toISOString() });
    } catch (error) {
      if (!check.signal.aborted) setMdoc({ ...failureState(error, fromWallet, nearby), nearby });
    } finally {
      if (current.current === check) current.current = null;
    }
  }, []);
  const connectNearby = selection => {
    if (mdoc?.state === "ready" && !current.current) return checkMdoc({ engagement: mdoc.engagement, selection });
  };
  const attachPaper = useCallback(paper => {
    setMdoc(previous => previous?.state === "verified"
      ? { ...previous, paper, paperRevision: previous.paperRevision + 1 } : previous);
  }, []);
  return { mdoc, clearMdoc, checkMdoc, prepareNearby, connectNearby, attachPaper };
}
