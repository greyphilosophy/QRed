import { restricted, verificationOnly } from "./restricted/profile.js";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { moduleFailed, onModuleFailure, unavailableMessage } from "./restricted/failure.js";
import { mlDsaRestriction } from "./mlDsa.js";
import { QrScanner } from "./QrScanner.jsx";
import { PdfSealForm } from "./PdfSealForm.jsx";
import { SealVerification, useSealVerification } from "./SealVerification.jsx";
import { AboutQRed } from "./AboutQRed.jsx";
import { ExampleWalkthrough } from "./ExampleWalkthrough.jsx";
import { supportsMdocWallet } from "./mdoc/wallet.js";
import { AppIcon, QRedMark } from "./AppIcon.jsx";
import { isMobileDevice, useAppNavigation } from "./appNavigation.js";
import "./verification.css";
import "./app.css";

const titles = { home: "Document Verifier", check: "Document check", camera: "Camera", seal: "Seal PDF", about: "About QRed", example: "Try an example" };

export function BuildVersion({ commit = import.meta.env.QRED_BUILD_ID,
  revisionDate = import.meta.env.QRED_BUILD_DATE } = {}) {
  if (typeof commit !== "string" || !/^[0-9a-f]{40}$/.test(commit)) {
    return <p className="qred-build-version">Build unknown</p>;
  }
  const date = typeof revisionDate === "string" && /^\d{4}-\d{2}-\d{2}$/.test(revisionDate)
    ? new Date(revisionDate + "T00:00:00Z") : null;
  const validDate = date && Number.isFinite(date.getTime()) &&
    date.toISOString().slice(0, 10) === revisionDate;
  return <p className="qred-build-version">
    <a href={`https://github.com/greyphilosophy/QRed/commit/${commit}`}
      target="_blank" rel="noopener noreferrer" title={commit}>Build {commit.slice(0, 8)}</a>
    {validDate && <>· <time dateTime={revisionDate} title="Source revision date (UTC)">
      {new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" }).format(date)}
    </time></>}
  </p>;
}

function App() {
  const { route, navigate, back, review } = useAppNavigation();
  const verificationUnavailable = useSyncExternalStore(onModuleFailure, moduleFailed);
  const [visitedSeal, setVisitedSeal] = useState(route === "seal");
  const [sealingBusy, setSealingBusy] = useState(false);
  const [mobile] = useState(isMobileDevice);
  const app = useRef(null);
  const cameraWasScanning = useRef(false);
  const verification = useSealVerification();
  const hasCheck = Boolean(verification.hasActivity || verification.seals.length || verification.scanImages.photos.length || verification.busy);

  useEffect(() => { if (route === "seal") setVisitedSeal(true); }, [route]);
  useEffect(() => {
    document.title = `QRed — ${titles[route]}`;
    const view = app.current?.querySelector(`[data-qred-view="${route}"]`);
    const heading = (route === "seal" && view?.querySelector(".seal-progress-panel[data-sealing-active]")) ||
      (route === "check" && view?.querySelector(".review-summary > h3, .signer-information > h3, .photo-finding-heading, .photo-result h3")) || view?.querySelector("h1, h2");
    if (heading) {
      heading.tabIndex = -1;
      heading.focus({ preventScroll: true });
      if (route !== "check") (heading.matches(".seal-progress-panel") ? heading : app.current)?.scrollIntoView?.({ block: "start" });
    }
  }, [route]);
  useEffect(() => {
    if (route !== "camera") { cameraWasScanning.current = false; return; }
    if (verification.scanning) {
      if (!cameraWasScanning.current) {
        const camera = app.current?.querySelector(".ar-display-scanning");
        camera?.querySelector(".ar-button-primary")?.focus({ preventScroll: true });
        camera?.scrollIntoView?.({ block: "start" });
      }
      cameraWasScanning.current = true;
    }
    else cameraWasScanning.current = false;
  }, [route, verification.scanning]);

  useEffect(() => {
    const { mdoc } = verification;
    if (route !== "check" && ((mdoc?.fromWallet && mdoc.state === "checking") ||
        (route !== "camera" && mdoc?.nearby && ["reading", "ready"].includes(mdoc.state)))) verification.clear();
  }, [route, verification.mdoc, verification.clear]);

  function choosePhoto(browseFiles = true) {
    navigate("check");
    const picker = document.getElementById(browseFiles ? "qr-scan-file" : "qr-image");
    const details = picker?.closest("details");
    if (details) details.open = true;
    // Keep the native picker within the user's click, including on mobile.
    picker?.click();
  }

  function requestWallet() {
    navigate("check");
    void verification.openMdoc();
  }

  function finishCheck() {
    verification.clear();
    navigate("home", { replace: true });
  }

  function finishSealing() {
    setVisitedSeal(false);
    navigate("home", { replace: true });
  }

  function prepareOffline() {
    navigate("check");
    const details = app.current?.querySelector("[data-offline-preparation]");
    if (details) details.open = true;
    verification.textChecks.prepareOffline().catch(() => {});
  }

  return <main className={`homepage qred-app qred-view-${route}`} ref={app}>
    <header className="qred-app-header">
      <div className="qred-shell">
        <button type="button" className="qred-wordmark" aria-label="QRed home"
          aria-describedby={route === "home" ? "qred-brand-purpose" : undefined} onClick={() => navigate("home")}>
          <QRedMark size={36} />
          <span className="qred-brand-type"><span className="qred-brand-name">QRed</span>
            {route === "home" && <span id="qred-brand-purpose">{verificationOnly ? "Document verification" : "Document sealing & verification"}</span>}
          </span>
        </button>
        <button type="button" className="qred-about-link" aria-label="About QRed" aria-current={route === "about" ? "page" : undefined}
          onClick={() => navigate("about")}><AppIcon name="info" />{route === "home" ? "About" : "About QRed"}</button>
      </div>
    </header>
    <div className="qred-shell">
      {restricted ? <p role="status" className="qred-crypto-banner">{verificationOnly ? "Verification only · Ed25519 and SHA-256 · Evaluation" : "Restricted · Ed25519 and SHA-256 · Evaluation only"}
        <button type="button" onClick={() => navigate("about")}>Module details</button></p> :
        mlDsaRestriction && <p role="status">{mlDsaRestriction}</p>}
      {verificationUnavailable && !restricted && route !== "seal" && <p role="alert" className="qred-verification-error">{unavailableMessage}</p>}
      {route !== "home" && <button type="button" className="qred-back" onClick={back}><AppIcon name="back" />Back</button>}

      <section data-qred-view="home" hidden={route !== "home"} className="qred-home">
        <section className="qred-check-group" aria-labelledby="qred-check-title">
          <h1 id="qred-check-title">Check document</h1>
          <p className="qred-check-note">Your browser checks the seal. No sign-in needed.</p>
          <div className="qred-check-methods">
            <button type="button" className="qred-method qred-method-primary" onClick={() => navigate("camera")}><AppIcon name="camera" /><span>Camera</span></button>
            <button type="button" className="qred-method" onClick={() => choosePhoto(true)}><AppIcon name="file" /><span>File</span></button>
          </div>
          {mobile && <p className="qred-mobile-security">Use airplane mode for extra security</p>}
          {hasCheck && <button type="button" className="qred-resume" onClick={() => navigate("check")}>Return to document check</button>}
        </section>
        {!verificationOnly && <section className="qred-seal-group" aria-labelledby="qred-secure-title">
          <h2 id="qred-secure-title">Secure document</h2>
          <button type="button" className="qred-seal-entry" onClick={() => navigate("seal")}><QRedMark size={20} />Seal PDF</button>
        </section>}
        {!verificationOnly && <button type="button" className="qred-example-entry" onClick={() => navigate("example")}>
          <span className="qred-example-entry-label">What if a date changes?</span><span>Try an example <span aria-hidden="true">›</span></span>
        </button>}
        {verification.notice === "Check cleared. Camera off." && <p className="qred-completion" role="status">{verification.notice}</p>}
        <footer className="qred-home-footer">
          <nav aria-label="Project information">
            <a href="/privacy.html" target="_blank" rel="noopener noreferrer" aria-label="Privacy (opens in a new tab)">Privacy</a>
            <a href="/security.html" target="_blank" rel="noopener noreferrer" aria-label="Security (opens in a new tab)">Security</a>
            <a href="https://github.com/greyphilosophy/QRed" target="_blank" rel="noopener noreferrer" aria-label="Code on GitHub (opens in a new tab)">
              GitHub <AppIcon name="external" />
            </a>
            <a href="mailto:greyphilosophy%2BQRed@gmail.com">Contact</a>
          </nav>
          <BuildVersion />
        </footer>
      </section>

      {!verificationOnly && route === "example" && <section data-qred-view="example" className="qred-example-view">
        <ExampleWalkthrough onSeal={() => navigate("seal")} onCheck={() => navigate("home")} />
      </section>}

      {route === "camera" && <section data-qred-view="camera" className="qred-camera-view">
        <QrScanner key={verification.session} autoStart compact returnPayload collectSeals publicKey={verification.publicKey}
          beforeScan={() => { verification.beginPhotoCheck(); verification.setNotice(""); return verification.textChecks.prepare(); }}
          onScanningChange={verification.setScanning} onChoosePhoto={choosePhoto}
          collectionProgress={verification.progress} onSealDetected={verification.addSeal}
          onClose={back} onReview={review}
          resultPanel={<div className="ar-result-panel"><h2>Pages captured</h2><p>{verification.progress?.message}</p><button onClick={review}>Review page checks</button></div>} />
      </section>}

      <section data-qred-view="check" hidden={route !== "check"} className="qred-check-view">
        {verification.mdoc?.state !== "verified" && !["collecting", "verified"].includes(verification.healthCard?.state) && <div className="qred-check-toolbar" aria-label="Add pages to the document check">
          <button type="button" onClick={() => navigate("camera")}><AppIcon name="camera" />Camera</button>
          <button type="button" onClick={() => choosePhoto(true)}><AppIcon name="file" />File</button>
        </div>}
        <SealVerification verification={verification} active={route === "check"} onFinish={finishCheck}
          onActivity={() => navigate("check")} onScanMore={() => navigate("camera")}
          onChooseMore={() => choosePhoto(true)} />
      </section>

      {!verificationOnly && (visitedSeal || route === "seal") && <section data-qred-view="seal" hidden={route !== "seal"} className="pdf-stamp-tool" id="pdf-stamp-tool">
        <PdfSealForm active={route === "seal"} onBusyChange={setSealingBusy} onUsePublicKey={verification.setPublicKey} onOpenAbout={() => navigate("about")} />
        <div className="qred-seal-session-actions"><button type="button" className="qred-secondary-action" onClick={finishSealing} disabled={sealingBusy}>Finish &amp; clear</button></div>
      </section>}

      <section data-qred-view="about" hidden={route !== "about"}>
        <AboutQRed active={route === "about"} onPrepareOffline={prepareOffline} hasCheck={hasCheck}
          onRequestWallet={!restricted && supportsMdocWallet() ? requestWallet : undefined} />
      </section>
    </div>
  </main>;
}

export default App;
