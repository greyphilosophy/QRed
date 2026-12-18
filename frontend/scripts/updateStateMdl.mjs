import { createHash, X509Certificate } from "node:crypto";
import { readFileSync } from "node:fs";
import { strictUtf8 } from "../src/byteCodec.js";
import { trustList } from "../src/mdoc/mobileTrustData.js";
import { illinoisRootPin, manualPublications, paddedUsagePins, stateCertificate } from "../src/mdoc/stateMdl.js";
import { parseJson } from "../src/parseJson.js";
import { readBounded } from "../src/registry/transport.js";

const releases = new Map([
  ["US-CO", {
    month: "2026-07", path: "/sites/default/files/Colorado%20IACA%20Certificate%20July%202026.zip",
    sha256: "6468ba616a6de1f543bf16e9c75882a64df2d0bb7e38b197caf2441dbc60e232",
    issuerId: "x509_aki:rx_A2jq0ruxftlY-c657YVBhsRI",
  }],
  ["US-GA", {
    month: "2026-10", path: "/document/document/mobile-credential-root-oct-2026/download",
    sha256: "df00a6e5292b5bd0975f6b08026f94e8399be13bb302a21255071b6127711209",
    issuerId: "x509_aki:ha2w6kpJ7GofsERhWO8B65n1TXY",
  }],
  ["US-IL", {
    month: null, path: "/content/dam/departments/drivers/mobile-id/IACAroot.zip",
    pem: true,
    sha256: illinoisRootPin, issuerId: "x509_aki:1mocVx1pknkRfkCcqMNw6rc7Kdo",
  }],
  ["US-MT", {
    month: null, path: "/wp-content/uploads/mdl_certificate/MT-mDL-root-certificate.cer",
    archive: false,
    sha256: "d0f9f9ac7ec847c245b5d7ba106c31dd727b31c8c5e658a153bde83af5c347cf",
    issuerId: "x509_aki:I0-hpnnb-Y53pVjpRENxe7Xvdc8",
  }],
  ["US-NM", {
    month: "2025-10", path: "/wp-content/uploads/2025/10/New-Mexico-IACA-Certificate.zip",
    sha256: "c7878ed308233358da7055768a0c20a9dafeda0856eb88c330d2b6658460bce3",
    issuerId: "x509_aki:wDtVKIe7jBPw2n78JqJgSuf1wno",
  }],
  ["US-OH", {
    month: null, path: "/bmvonline/home/Downloads/ohio_mdl_iaca_root_2024.zip",
    title: /Download\s+IACA\s+Certificate/i, pem: true,
    sha256: paddedUsagePins["US-OH"], issuerId: "x509_aki:Lx4k_1KTsUo51qvuBREJwYHbXwg",
  }],
  ["US-PR", {
    month: null, path: "https://docs.pr.gov/files/ID_movil-mDL/Certificado_IACA/PRDTOPProdCA.pem",
    title: /Descargar\s+el\s+Certificado/i, pem: true, archive: false,
    sha256: paddedUsagePins["US-PR"], issuerId: "x509_aki:Gjv4xc68io-nxd-htquQiI5OM9w",
  }],
]);

const digest = data => createHash("sha256").update(data).digest("hex");

function requireMatch(ok, reason) {
  if (!ok) throw Error("Review state mobile license certificates: " + reason);
}

export async function checkSnapshot(records) {
  requireMatch(Array.isArray(records) && records.length === releases.size, "unexpected number of records");
  for (const [province, { month, path, sha256, issuerId, pem = false, archive = true }] of releases) {
    const row = records.find(item => item.province === province);
    requireMatch(row && Object.keys(row).length === 9 + Number(pem) + Number(archive)
      && (province === "US-GA" ? typeof row.certificate === "string" :
        row.certificateRef === "universal-verify/trust-list.json"), province);
    const base64 = await stateCertificate(row);
    requireMatch(base64 && row.sha256 === sha256 && row.issuerId === issuerId
      && row.publishedMonth === month && row.certificateUrl === new URL(path, row.source).href
      && (!archive || (typeof row.archiveSha256 === "string" && /^[0-9a-f]{64}$/.test(row.archiveSha256)))
      && row.checkedAt === new Date(row.checkedAt).toISOString() && (!month || row.checkedAt > month), province + " metadata");
    if (pem) {
      const record = trustList.find(entry => entry.issuer_id === issuerId);
      requireMatch(row.pemSha256 === digest(record.certificates[0].data), province + " published PEM");
    }
    const root = new X509Certificate(Buffer.from(base64, "base64"));
    const subject = root.subject.split("\n");
    requireMatch(root.raw.toString("base64") === base64 && root.ca && root.checkIssued(root) && root.verify(root.publicKey)
      && subject.includes("C=US") && subject.includes("ST=" + province), province + " root");
  }
}

function currentLink(page, { source, province, pemSha256 }) {
  if (province === "US-NM") {
    // MVD labels the link “here”, so identify it by the preceding certificate notice.
    const links = new Set();
    for (const notice of page.matchAll(/\bIACA\s+(?:Root\s+)?Certificate\b/gi)) {
      const start = notice.index + notice[0].length;
      const anchor = /^\s*<a(?=\s)[^<>]*?\shref\s*=\s*(["'])([^<>"']+)\1[^<>]*>/i.exec(page.slice(start, start + 1024));
      if (!anchor) return null;
      links.add(new URL(anchor[2], source).href);
    }
    return links.size === 1 ? links.values().next().value : null;
  }
  if (province === "US-OH") {
    const hashes = [...page.matchAll(/SHA256:\s*([a-f0-9]{64})\b/gi)];
    requireMatch(hashes.length === 1 && hashes[0][1].toLowerCase() === pemSha256, province + " fingerprint changed");
  }
  const title = releases.get(province).title ?? /IACA\s+Root\s+Certificate/i;
  const links = [];
  for (const match of page.matchAll(/<a\s+[^<>]*?\bhref="([^"]+)"[^<>]*>/gi)) {
    const label = page.slice(match.index + match[0].length, match.index + match[0].length + 1024)
      .split(/<\/a>/i, 1)[0].replace(/<[^>]*>/g, " ");
    if (title.test(label) && !/previous/i.test(label)) {
      links.push(new URL(match[1], source).href);
    }
  }
  return links.length === 1 ? links[0] : null;
}

export async function reviewStateFile(records, province, bytes) {
  requireMatch(manualPublications.includes(province), "expected a manual source");
  await checkSnapshot(records);
  const row = records.find(item => item.province === province);
  const filePin = row.archiveSha256 ?? row.pemSha256;
  if (filePin) {
    requireMatch(digest(bytes) === filePin, row.province + " download changed");
    return;
  }
  const pem = /^-----BEGIN CERTIFICATE-----\r?\n([A-Za-z0-9+/=\r\n]+)\r?\n-----END CERTIFICATE-----(?:\r?\n)?$/.exec(strictUtf8.decode(bytes));
  requireMatch(pem && pem[1].replace(/[\r\n]/g, "") === await stateCertificate(row), row.province + " download changed");
}

export async function monitorSources(records, fetcher = fetch) {
  await checkSnapshot(records);
  const timeouts = [];
  async function get(province, url, limit) {
    for (const deadline of [15_000, 20_000]) {
      const signal = AbortSignal.timeout(deadline);
      try {
        const response = await fetcher(url, {
          signal, redirect: "error", credentials: "omit",
        });
        if (response.status !== 200) {
          response.body?.cancel().catch(() => {});
          throw Error("Unexpected publisher response HTTP " + response.status);
        }
        return await readBounded(response, limit);
      } catch (error) {
        if (error.name !== "TimeoutError" && error.cause?.code !== "UND_ERR_CONNECT_TIMEOUT" && !signal.aborted) {
          throw Error(province + " request failed at " + url, { cause: error });
        }
      }
    }
    timeouts.push(province + " " + url);
    return null;
  }
  for (const row of records) {
    const { province, source, certificateUrl } = row;
    if (manualPublications.includes(province)) continue;
    const page = await get(province, source, 512 * 1024);
    if (page) requireMatch(currentLink(strictUtf8.decode(page), row) === certificateUrl, province + " publication changed");
    const bytes = await get(province, certificateUrl, 64 * 1024);
    if (bytes) requireMatch(digest(bytes) === (row.archiveSha256 ?? row.pemSha256), province + " download changed");
  }
  requireMatch(!timeouts.length, "timed out twice at " + timeouts.join(", "));
}

if (import.meta.main) {
  const [mode = "--check", province, file] = process.argv.slice(2);
  requireMatch((["--check", "--update"].includes(mode) && province === undefined)
    || (mode === "--review" && manualPublications.includes(province) && file && process.argv.length === 5),
    "expected --check, --update or --review <US-IL|US-MT> <local file>");
  const records = parseJson(readFileSync(new URL("../src/registry/state-mdl/authorities.json", import.meta.url)));
  if (mode === "--update") {
    await monitorSources(records);
    console.log("Automatic mobile ID sources verified. Illinois and Montana publications require manual review.");
  } else if (mode === "--review") {
    await reviewStateFile(records, province, readFileSync(file));
    console.log(province + " file matches the reviewed pin. Confirm the publication link manually.");
  } else {
    await checkSnapshot(records);
    console.log("State mobile license certificates verified offline");
  }
}
