window.counts = {generate: 0, derive: 0, sign: 0, verify: 0, digest: 0};
window.faults = 0;
window.responses = 0;
window.lastEmpty = false;
window.Worker = class extends Worker {
    constructor(...args) {
        super(...args);
        this.addEventListener("message", ({data}) => {
            window.responses++;
            window.lastEmpty = data == null;
            if (!Array.isArray(data?.approved) || !Object.hasOwn(counts, data.op)) return;
            if (window.fault === "indicator" || (window.fault === "verify-indicator" && data.op === "verify")) {
                data.approved = [];
                window.faults++;
            }
            if (window.fault === "mode") { data.enforced = false; window.faults++; }
            if (window.fault === "version") { data.version = "v1.0.0"; window.faults++; }
            if (window.fault === "positive" && data.op === "verify" && !data.valid) {
                data.valid = true;
                window.faults++;
            }
            if (data.enabled === true && data.enforced === true && data.version === "v1.0.1" &&
                data.approved.includes(data.op)) counts[data.op]++;
        }, true);
    }
    postMessage(data, ...args) {
        if (["sign", "generate", "derive", "enroll", "protect", "approve"].includes(window.fault)) {
            data.request = { op: window.fault, key: new Uint8Array(32), message: new Uint8Array(1) };
            window.faults++;
        }
        if (window.fault === "binary" && data?.source instanceof ArrayBuffer && data.request) {
            data.source = data.source.slice(0);
            // Damage only the expected integrity digest of this disposable
            // in-memory copy. A parse error would never exercise Go startup.
            const bytes = new Uint8Array(data.source);
            const marker = Uint8Array.of(255, ...new TextEncoder().encode(" Go fipsinfo "), 255, 0);
            const offset = bytes.findIndex((n, i) => n === 255 && marker.every((b, j) => bytes[i + j] === b));
            if (offset < 0) throw new Error("Missing integrity record");
            bytes[offset + marker.length] ^= 1;
            if (!WebAssembly.validate(bytes)) throw new Error("Invalid Wasm control");
            window.faults++;
        }
        return super.postMessage(data, ...args);
    }
};
