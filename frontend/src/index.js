import React from "react";
import { createRoot } from "react-dom/client";
import App from "./App.jsx";
import { startRegistrySync } from "./registry/sync.js";

startRegistrySync();
void import("./vc/verify.js").catch(() => {});

createRoot(document.getElementById("root")).render(React.createElement(App));

// Register service worker for offline PWA support
if ("serviceWorker" in navigator) {
  window.addEventListener("load", () => {
    navigator.serviceWorker.register("/sw.js").catch(() => {});
  });
}
