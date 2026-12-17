import { useEffect, useRef, useState } from "react";
import { connectWallet } from "./ethereumWallet.js";

function discoverWallets(publish) {
  const available = new Map();
  function add(provider, label) {
    if (typeof provider?.request !== "function" || available.has(provider) || available.size >= 32) return;
    const name = typeof label === "string" && /^[\p{L}\p{N} ._'-]{1,60}$/u.test(label) ? label : "Browser wallet";
    available.set(provider, { provider, name });
    publish([...available.values()]);
  }
  function announced(event) {
    try {
      const detail = event.detail;
      add(detail?.provider, detail?.info?.name);
    } catch { /* Ignore unreadable announcements. */ }
  }
  window.addEventListener("eip6963:announceProvider", announced);
  window.dispatchEvent(new Event("eip6963:requestProvider"));
  if (!available.size) {
    try {
      const injected = window.ethereum;
      const providers = injected?.providers;
      for (const provider of Array.isArray(providers) && providers.length ? providers.slice(0, 32) : [injected]) {
        add(provider, provider?.isMetaMask ? "MetaMask" : "Browser wallet");
      }
    } catch { /* Later announcements can still provide a wallet. */ }
  }
  return () => window.removeEventListener("eip6963:announceProvider", announced);
}

export function WalletSigning({ file, loading, disabled, onSeal }) {
  const [providers, setProviders] = useState([]);
  const [index, setIndex] = useState(0);
  const [wallet, setWallet] = useState(null);
  const [message, setMessage] = useState("");
  const connection = useRef(null);
  const [connecting, setConnecting] = useState(false);

  useEffect(() => {
    const stop = discoverWallets(setProviders);
    return () => {
      stop();
      connection.current?.abort();
    };
  }, []);

  useEffect(() => {
    const provider = wallet?.provider;
    if (!provider?.on || !provider.removeListener) return;
    function reset() {
      setWallet(null);
      setMessage("Account or network changed. Check the wallet and connect again.");
    }
    const events = ["accountsChanged", "chainChanged", "disconnect"];
    try { for (const event of events) provider.on(event, reset); }
    catch { reset(); }
    return () => {
      for (const event of events) {
        try { provider.removeListener(event, reset); } catch { /* Provider disconnected. */ }
      }
    };
  }, [wallet]);

  async function connect() {
    if (connection.current || !providers[index]) return;
    const controller = new AbortController();
    connection.current = controller;
    setConnecting(true);
    setMessage("Approve the connection in your wallet.");
    try {
      const selected = await connectWallet(providers[index].provider, controller.signal);
      if (!controller.signal.aborted) {
        setWallet(selected);
        setMessage("");
      }
    } catch (error) {
      if (!controller.signal.aborted) setMessage(error.message);
    } finally {
      if (connection.current === controller) {
        connection.current = null;
        setConnecting(false);
      }
    }
  }

  return <section className="seal-private-section" aria-label="Ethereum wallet signing">
    <h3>Sign with an Ethereum wallet</h3>
    <p className="seal-auth-copy">Use a regular MetaMask account or a compatible browser wallet with EIP-712 support.
      Check each prompt. Wallet names are self-reported. Smart contract signatures are unsupported. Never enter a seed phrase or approve a transaction for QRed.</p>
    <p className="seal-key-help">Your address and chain ID will be public on every seal and may link documents to your transaction history.
      Your wallet sees document fingerprints, time, counts and file size. It may use network services.
      Recipients can check signatures offline. They must confirm who controls the address separately.</p>
    <div className="seal-key-start-actions">
      {!providers.length ? <p role="status">No browser wallet detected. Open QRed in MetaMask’s browser or enable a compatible extension and reopen this option.</p> : <>
        <label htmlFor="ethereum-provider">Browser wallet</label>
        <select id="ethereum-provider" value={index} disabled={loading || connecting || !!wallet}
          onChange={event => { setIndex(Number(event.target.value)); setMessage(""); }}>
          {providers.map(({ name }, i) => <option key={i} value={i}>{name}{providers.length > 1 ? " · " + (i + 1) : ""}</option>)}
        </select>
        {wallet ? <>
          <p className="seal-key-help">Signing address on chain {wallet.chain_id}<br /><code dir="ltr" style={{ overflowWrap: "anywhere" }}>{wallet.wallet_address}</code></p>
          <button type="button" className="seal-secondary-action" disabled={loading} onClick={() => setWallet(null)}>Change wallet</button>
          <p className="seal-key-help">Review two signatures. First approve the document pages, then approve the finished PDF. No gas fee or blockchain transaction.</p>
          <button type="button" className="seal-primary-action" disabled={!file || loading || disabled}
            onClick={() => onSeal(wallet)}>Seal and save PDF</button>
        </> : connecting ? <button type="button" className="seal-secondary-action" onClick={() => {
          connection.current?.abort();
          setMessage("Connection cancelled. Close any pending wallet request.");
        }}>Cancel connection</button> :
          <button type="button" className="seal-secondary-action" onClick={connect} disabled={loading}>Connect wallet</button>}
      </>}
      {message && <p role="status">{message}</p>}
    </div>
  </section>;
}
