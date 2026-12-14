// This script follows the vendor's wasm_exec.js in a single-use worker.
globalThis.onmessage = async ({ data }) => {
  let exit = null;
  globalThis.request = data.request;
  console.log = console.warn = console.error = () => {};
  try {
    const go = new globalThis.Go();
    go.env.GODEBUG = "fips140=only";
    go.exit = code => { exit = code; };
    const { instance, module } = await WebAssembly.instantiate(data.source, go.importObject);
    await go.run(instance, module, data.source);
    globalThis.postMessage(exit === 0 ? globalThis.response : null);
  } catch {
    globalThis.postMessage(null);
  } finally {
    data.request.key?.fill(0);
    data.request.message?.fill(0);
    globalThis.response?.secretKey?.fill(0);
    globalThis.close();
  }
};
