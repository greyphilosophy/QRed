import { restricted } from "./restricted/profile.js";
import { onModuleFailure } from "./restricted/failure.js";
import { startModule } from "./restricted/module.js";
import React from "react";
import { createRoot } from "react-dom/client";
import App from "./App.jsx";
import { markUrl } from "./AppIcon.jsx";
import { loadRestrictedRegistry, startRegistrySync } from "./registry/sync.js";
import { startCaliforniaUpdates } from "./registry/californiaStatus.js";
import { startStatusSync } from "./registry/statusCache.js";

const root = createRoot(document.getElementById("root"));
const showApp = () => root.render(React.createElement(App));
document.querySelector('link[rel="icon"]')?.setAttribute("href", markUrl);
if (restricted) {
  const status = (role, text) => root.render(React.createElement("main", { role, className: "qred-crypto-start" }, text));
  status("status", "Checking the Go module before starting restricted QRed…");
  onModuleFailure(() => status("alert", "Restricted session stopped. Local cryptography unavailable. Check the installation and reload. No other provider will be used."));
  startModule().then(loadRestrictedRegistry).then(showApp, () => {});
} else {
  startRegistrySync();
  startStatusSync();
  startCaliforniaUpdates();
  void import("./vc/verify.js").catch(() => {});
  showApp();
}

// Register service worker for offline PWA support
if ("serviceWorker" in navigator) {
  window.addEventListener("load", () => {
    navigator.serviceWorker.register("/sw.js").catch(() => {});
  });
}
