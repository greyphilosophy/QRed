import { useEffect, useRef, useState } from "react";
import { prepareAccountPdfSeal } from "../pdfClientSeal.js";
import { prepareAccountSignIn, finishAccountSignIn, accountSealingAvailable } from "../accountSealing.js";
import { AUTH_PROVIDERS } from "../authProviders.js";
import { ACCOUNT_SESSION_SECONDS } from "../accountAuthLimits.js";

export function usePreparedAccountSeal({ active, file, pageScalingStrategy, pageLayouts, preparationCache,
  offline, attempt, bootstrapUrl, onStart, onPageProblems }) {
  const [prepared, setPrepared] = useState(null);
  const [preparing, setPreparing] = useState(false);
  const [progress, setProgress] = useState(null);
  const [error, setError] = useState(null);
  const [retry, setRetry] = useState(0);
  const [paused, setPaused] = useState(false);
  const preparedRef = useRef(null);

  // Prepare local PDF work before enabling provider links. The original File
  // and prepared plans remain in this tab's memory.
  useEffect(() => {
    if (!active || attempt.current || paused || !file || offline || !accountSealingAvailable) {
      setPrepared(null);
      setPreparing(false);
      setProgress(null);
      setError(null);
      return;
    }
    let current = true;
    const controller = new AbortController();
    const createdSessions = [];
    let refreshTimer;
    preparedRef.current = null;
    setPrepared(null);
    setPreparing(true);
    setProgress({ stage: "account-setup" });
    setError(null);
    onStart?.();
    const work = async () => {
      const response = await fetch("/api/auth/config", {
        signal: controller.signal, credentials: "same-origin",
      });
      if (!response.ok) throw new Error("Could not check account sign-in availability");
      const config = await response.json();
      if (!config || typeof config !== "object") throw new Error("Invalid account sign-in configuration");
      const enabled = Object.keys(AUTH_PROVIDERS).filter(id => config[id] === true);
      if (!enabled.length) throw new Error("No account sign-in providers are enabled");
      const preparedPdf = await prepareAccountPdfSeal({
        file, bootstrapUrl, encodingStrategy: "automatic", pageScalingStrategy, pageLayouts, preparationCache,
        signal: controller.signal,
        onProgress: update => {
          if (current && !controller.signal.aborted && !attempt.current) setProgress(update);
        },
      });
      if (controller.signal.aborted) return;
      setProgress({ stage: "authorizing" });
      const startSession = prepareAccountSignIn(preparedPdf.pages);
      const results = await Promise.allSettled(enabled.map(async providerId => {
        const session = await startSession(providerId, { signal: controller.signal });
        createdSessions.push(session);
        return [providerId, session];
      }));
      if (!current || controller.signal.aborted) return;
      const sessions = Object.fromEntries(results.filter(result => result.status === "fulfilled")
        .map(result => result.value));
      if (!Object.keys(sessions).length) {
        const failed = results.find(result => result.status === "rejected");
        throw failed?.reason || new Error("Account sign-in preparation failed");
      }
      const value = { file, pageScalingStrategy, pageLayouts, prepared: preparedPdf, sessions };
      preparedRef.current = value;
      setPrepared(value);
      setPreparing(false);
      setProgress(null);
      // Renew document-bound authorization links by preparing the PDF and
      // provider sessions again before the earliest session expires.
      const remaining = Math.min(...Object.values(sessions).map(session =>
        session.startedAt + ACCOUNT_SESSION_SECONDS * 1000 - Date.now() - 20000));
      refreshTimer = setTimeout(() => {
        if (current && !attempt.current) setRetry(value => value + 1);
      }, Math.max(1000, remaining));
    };
    void work().catch(error => {
      if (current && !controller.signal.aborted) {
        setPrepared(null);
        setPreparing(false);
        setProgress(null);
        if (error.pageProblems?.length && onPageProblems) {
          setPaused(true);
          onPageProblems(error.pageProblems);
        } else setError(error);
      }
    });
    return () => {
      current = false;
      clearTimeout(refreshTimer);
      controller.abort();
      if (preparedRef.current?.file === file) preparedRef.current = null;
      for (const session of createdSessions) {
        if (attempt.current?.session === session) continue;
        void finishAccountSignIn(session.provider, session);
      }
    };
  }, [active, attempt, file, pageScalingStrategy, pageLayouts, preparationCache, offline, retry, paused,
    bootstrapUrl, onStart, onPageProblems]);

  const matches = active && !offline && !paused && prepared?.file === file &&
    prepared?.pageScalingStrategy === pageScalingStrategy && prepared?.pageLayouts === pageLayouts;
  return {
    prepared: matches ? prepared : null, preparing, progress, error, paused,
    getPrepared: () => matches ? preparedRef.current : null,
    pause: () => setPaused(true),
    resume: () => setPaused(false),
    retry: () => setRetry(value => value + 1),
  };
}
