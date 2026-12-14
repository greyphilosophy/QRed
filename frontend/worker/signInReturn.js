// Both kinds of callback run this in the provider tab after QRed verifies the account.
export const returnControls = `
  <div id="qred-sign-in-return" hidden>
    <p>Return to the original QRed tab to finish sealing your PDF. Do not reload that tab.</p>
    <button type="button" id="close-qred-sign-in">Try to close sign-in tab</button>
    <p id="close-qred-help" role="status" hidden>
      This tab is still open. Use your browser’s tab switcher to select the original QRed tab.
      You can close this sign-in tab manually.
    </p>
  </div>`;

export const returnScript = `
  function returnToDocument(id, origin) {
    const closeButton = document.getElementById("close-qred-sign-in");
    const closeHelp = document.getElementById("close-qred-help");
    document.getElementById("qred-sign-in-return").hidden = false;
    try {
      if (window.opener) window.opener.postMessage({ type: "qred-account-complete", id }, origin);
    } catch {}

    function tryClose() {
      clearTimeout(timer);
      timer = null;
      try { window.close(); } catch {}
      setTimeout(() => { closeHelp.hidden = false; }, 300);
    }
    closeButton.addEventListener("click", tryClose);
    // Allow one paint of the completed sign-in. Hidden tabs may suspend animation frames.
    let timer = setTimeout(tryClose, 500);
    requestAnimationFrame(() => requestAnimationFrame(() => {
      if (timer !== null) tryClose();
    }));
  }`;
