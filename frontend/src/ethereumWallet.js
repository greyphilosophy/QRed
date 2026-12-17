import { mlDsaRestriction } from "./mlDsa.js";
import { LocalCryptoUnavailable } from "./localCryptoError.js";
import { addressBytes, walletKeyId, walletLeaf } from "./walletRecord.js";
import { documentTreeWithProofs } from "./documentRoot.js";
import { parseWalletSignature, verifyWalletSignature, walletTypedData } from "./walletSignature.js";

const unavailable = "Use an Ethereum account that supports EIP-712 typed data in MetaMask or another compatible browser wallet.";
const changed = "Wallet account or network changed. Reconnect the wallet and start again.";

function requireWallet() {
  if (mlDsaRestriction) throw new LocalCryptoUnavailable("Ethereum signing is unavailable in this build.");
}

function account(accounts) {
  if (!Array.isArray(accounts) || typeof accounts[0] !== "string") throw new Error(changed);
  const address = accounts[0].toLowerCase();
  addressBytes(address);
  return address;
}

function chain(value) {
  if (typeof value !== "string" || !/^0x[0-9a-f]{1,14}$/i.test(value) || !Number.isSafeInteger(Number(value)) || !Number(value)) {
    throw new Error("The wallet returned an unsupported network ID.");
  }
  return Number(value);
}

function providerError(code) {
  return new Error(code === 4001 ? "Wallet request declined. No PDF was saved." : unavailable);
}

async function rpc(provider, method, signal, params) {
  signal.throwIfAborted();
  let abort;
  const stopped = new Promise((_, reject) => {
    abort = () => reject(signal.reason);
    signal.addEventListener("abort", abort, { once: true });
  });
  try {
    return await Promise.race([stopped, provider.request(params ? { method, params } : { method })]);
  } catch (error) {
    signal.throwIfAborted();
    throw providerError(error?.code);
  } finally {
    signal.removeEventListener("abort", abort);
  }
}

export async function connectWallet(provider, signal) {
  requireWallet();
  const wallet_address = account(await rpc(provider, "eth_requestAccounts", signal));
  const chain_id = chain(await rpc(provider, "eth_chainId", signal));
  return Object.freeze({ provider, wallet_address, chain_id });
}

export async function withWalletSigner(wallet, { signal: parent, onProgress }, run) {
  requireWallet();
  const { provider, wallet_address, chain_id } = wallet;
  const controller = new AbortController();
  const { signal } = controller;
  const cancel = () => controller.abort(parent.reason);
  const invalidate = () => controller.abort(new Error(changed));
  const events = ["accountsChanged", "chainChanged", "disconnect"];
  const watch = typeof provider.on === "function" && typeof provider.removeListener === "function";
  async function confirmAccount() {
    if (account(await rpc(provider, "eth_accounts", signal)) !== wallet_address ||
        chain(await rpc(provider, "eth_chainId", signal)) !== chain_id) throw new Error(changed);
    signal.throwIfAborted();
  }
  async function sign(page, receipt) {
    await confirmAccount();
    const payload = JSON.stringify(walletTypedData(page, receipt));
    onProgress?.({ stage: receipt ? "wallet-file" : "wallet-document" });
    const raw = await rpc(provider, "eth_signTypedData_v4", signal, [wallet_address, payload]);
    await confirmAccount();
    const signature = parseWalletSignature(raw);
    if (!verifyWalletSignature(signature, page, receipt)) throw new Error("Wallet signature does not match the selected account and document.");
    return signature;
  }
  parent?.throwIfAborted();
  parent?.addEventListener("abort", cancel, { once: true });
  try {
    if (watch) {
      try { for (const event of events) provider.on(event, invalidate); }
      catch { throw new Error(unavailable); }
    }
    const key_id = await walletKeyId(wallet_address);
    const result = await run({
      version: "B", key_id, wallet_address, chain_id,
      async signDocument(plans, timestamp) {
        const leaves = await Promise.all(plans.map((page, i) => walletLeaf(page.body, i + 1, page.pageEvidence)));
        const { root, proof } = await documentTreeWithProofs(leaves);
        const signature = await sign({ wallet_address, chain_id, timestamp, page_count: plans.length, document_root: root });
        return { root, proof, signature };
      },
      async signFile(page, receipt) {
        if (page.wallet_address !== wallet_address || page.chain_id !== chain_id) throw new Error(changed);
        return sign(page, receipt);
      },
    });
    signal.throwIfAborted();
    return result;
  } finally {
    controller.abort();
    parent?.removeEventListener("abort", cancel);
    if (watch) for (const event of events) {
      try { provider.removeListener(event, invalidate); } catch { /* The binding is already inactive. */ }
    }
  }
}
