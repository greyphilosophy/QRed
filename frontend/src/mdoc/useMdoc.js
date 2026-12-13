import { useCallback, useEffect, useRef, useState } from "react";
import { MAX_MDOC_BYTES, verifyMdoc } from "./verify.js";
import { requestMdocAgeProof } from "./wallet.js";
import { RevokedSignerError } from "./signerRevocation.js";

export const isPaperPdf = file => file?.type === "application/pdf" || /\.pdf$/i.test(file?.name || "");
export const isPaperFile = file => isPaperPdf(file) || /^image\/(jpeg|png|webp)$/.test(file?.type);

export function isMdocFile(file) {
  return /\.(?:mdoc|cbor)$/i.test(file.name) ||
    ["application/cbor", "application/vnd.iso.mdoc"].includes(file.type);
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

  const checkMdoc = useCallback(async (file, paper = null) => {
    current.current?.abort();
    const check = new AbortController();
    current.current = check;
    const fromWallet = !file;
    setMdoc({ state: "checking", fromWallet });
    try {
      if (file && file.size > MAX_MDOC_BYTES) {
        setMdoc({ state: "too-large" });
        return;
      }
      let result;
      if (fromWallet) {
        result = await requestMdocAgeProof({ signal: check.signal });
        if (result.deviceAuthenticated !== true) throw new Error("Unverified wallet response");
      } else {
        const bytes = new Uint8Array(await file.arrayBuffer());
        if (check.signal.aborted) return;
        result = await verifyMdoc(bytes);
      }
      if (!check.signal.aborted) setMdoc({ state: "verified", result, fromWallet, paper, paperRevision: 0, checkedAt: new Date().toISOString() });
    } catch (error) {
      if (check.signal.aborted) return;
      if (error instanceof RevokedSignerError) {
        setMdoc({ state: "revoked", revocation: error.revocation });
        return;
      }
      const code = error?.code;
      const cancelled = fromWallet && ["AbortError", "NotAllowedError"].includes(error?.name);
      setMdoc({ state: cancelled ? "cancelled" : ["signature", "digest", "validity", "device"].includes(code) ? code : "failed" });
    } finally {
      if (current.current === check) current.current = null;
    }
  }, []);
  const attachPaper = useCallback(paper => {
    setMdoc(previous => previous?.state === "verified"
      ? { ...previous, paper, paperRevision: previous.paperRevision + 1 } : previous);
  }, []);
  return { mdoc, clearMdoc, checkMdoc, attachPaper };
}
