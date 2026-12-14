import { useEffect, useRef, useState } from "react";
import { deriveSigningPublicKey, generateSigningKeyPair, normalizeSigningKey, readSigningKeyFile, signingKeyAlgorithm } from "./signingKeys.js";
import { ED25519 } from "./signatureProfile.js";
import { sshPublicKey } from "./external/sshKeys.js";

function saveText(text, filename) {
  const url = URL.createObjectURL(new Blob([text + "\n"], { type: "text/plain;charset=utf-8" }));
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  // Allow browsers to start the download before releasing its URL.
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function replacesPrivateKey(current, next) {
  if (!current.trim() || current === next) return false;
  try {
    return normalizeSigningKey(current, "private") !== normalizeSigningKey(next, "private");
  } catch {
    return true;
  }
}

export function useSigningKeys(onUsePublicKey) {
  const [privateKey, setKey] = useState("");
  const [issuerDid, setIssuerDid] = useState("");
  const [publicKey, setPublicKey] = useState("");
  const [newAlgorithm, setNewAlgorithm] = useState(ED25519);
  const algorithm = publicKey ? signingKeyAlgorithm(publicKey) : null;
  const [status, setStatus] = useState("");
  const [error, setError] = useState(false);
  const [busy, setBusy] = useState(false);
  const [visible, setVisible] = useState(false);
  const derivedFor = useRef("");

  function setPrivateKeyValue(value, { confirmReplacement = false } = {}) {
    if (replacesPrivateKey(privateKey, value)) {
      if (confirmReplacement && !window.confirm("Replace the current signing keys with this private key? Save your current private key first if you want to reuse it.")) return false;
      setIssuerDid("");
    }
    setKey(value);
    return true;
  }

  useEffect(() => {
    let current = true;
    if (derivedFor.current === privateKey) return;
    derivedFor.current = "";
    setPublicKey("");
    if (privateKey.trim()) deriveSigningPublicKey(privateKey)
      .then(key => { if (current) { derivedFor.current = privateKey; setPublicKey(key); } }).catch(() => {});
    return () => { current = false; };
  }, [privateKey]);

  useEffect(() => {
    if (algorithm) setNewAlgorithm(algorithm);
  }, [algorithm]);

  useEffect(() => {
    if (typeof window === "undefined" || window.__qredTestMode !== true) return;
    window.__qredPublicKeys = publicKey;
    return () => { delete window.__qredPublicKeys; };
  }, [publicKey]);

  function reportStatus(text, failed = false) {
    setStatus(text);
    setError(failed);
  }

  async function generate(movementDigest) {
    if ((privateKey || publicKey) && !window.confirm("Replace the current keys with a new pair? Save your private key first if you want to reuse it.")) return;
    setBusy(true);
    reportStatus(`Generating an ${newAlgorithm} key pair in this browser...`);
    try {
      const keys = await generateSigningKeyPair(newAlgorithm, movementDigest);
      derivedFor.current = keys.privateKey;
      setPrivateKeyValue(keys.privateKey);
      setPublicKey(keys.publicKey);
      setVisible(false);
      reportStatus("Key pair generated. You can seal a PDF now. Save your private key to reuse this signing identity later.");
    } catch (error) {
      reportStatus(`Key generation failed: ${error.message}`, true);
    } finally {
      setBusy(false);
    }
  }

  async function openFile(file) {
    setBusy(true);
    reportStatus("Reading key file on this device...");
    try {
      const key = await readSigningKeyFile(file, "private");
      const matchingPublicKey = await deriveSigningPublicKey(key);
      if (!setPrivateKeyValue(key, { confirmReplacement: true })) {
        reportStatus("Key import cancelled. Current keys kept.");
        return;
      }
      derivedFor.current = key;
      setPublicKey(matchingPublicKey);
      setVisible(false);
      reportStatus("Private key opened. Matching public key derived. You can seal a PDF now.");
    } catch (error) {
      reportStatus(`Key import failed: ${error.message}`, true);
    } finally {
      setBusy(false);
    }
  }

  function save(kind) {
    try {
      const key = normalizeSigningKey(kind === "private" ? privateKey : publicKey, kind);
      saveText(key, `qred-${signingKeyAlgorithm(key).toLowerCase()}-${kind}-key.txt`);
      reportStatus(kind === "private"
        ? "Private key ready to save to your device. This file is unencrypted: keep it private and store it securely."
        : "Public key ready to save to your device. Share this key with anyone who needs to verify your seals.");
    } catch (error) {
      reportStatus(error.message, true);
    }
  }

  function useForVerification() {
    try {
      onUsePublicKey(normalizeSigningKey(publicKey, "public"));
      reportStatus("Public key selected for verification on this device. It will be used when you check your seals.");
    } catch (error) {
      reportStatus(error.message, true);
    }
  }

  function saveSshPublicKey() {
    try {
      saveText(sshPublicKey(publicKey), "qred-ed25519.pub");
      reportStatus("Add the .pub file’s contents to GitHub or GitLab as a signing key. Keep your private key secret.");
    } catch (error) {
      reportStatus(error.message, true);
    }
  }

  return {
    privateKey, publicKey, issuerDid, setIssuerDid, algorithm, newAlgorithm, setNewAlgorithm, status, error, busy, visible,
    setPrivateKey(value) { setPrivateKeyValue(value); reportStatus(""); },
    toggleVisibility() { setVisible(value => !value); },
    generate, openFile, save, saveSshPublicKey, useForVerification,
  };
}
