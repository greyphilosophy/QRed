import { createHash, X509Certificate } from "node:crypto";
import { readFileSync } from "node:fs";
import { strictUtf8 } from "../src/byteCodec.js";
import { trustList } from "../src/mdoc/mobileTrustData.js";
import { illinoisRootPin, paddedUsagePins, stateCertificate } from "../src/mdoc/stateMdl.js";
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
    title: /IACA\s+certificate/i, pem: true,
    sha256: illinoisRootPin, issuerId: "x509_aki:1mocVx1pknkRfkCcqMNw6rc7Kdo",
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

export async function monitorSources(records, fetcher = fetch, { warnPageTimeout } = {}) {
  await checkSnapshot(records);
  const timeouts = [];
  const missedPages = [];
  async function get(province, url, limit, failures) {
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
    failures.push(province + " " + url);
    return null;
  }
  for (const row of records) {
    const { province, source, certificateUrl, archiveSha256, pemSha256 } = row;
    const page = await get(province, source, 512 * 1024, province === warnPageTimeout ? missedPages : timeouts);
    if (page) requireMatch(currentLink(strictUtf8.decode(page), row) === certificateUrl, province + " publication changed");
    const bytes = await get(province, certificateUrl, 64 * 1024, timeouts);
    if (bytes) requireMatch(digest(bytes) === (archiveSha256 ?? pemSha256), province + " download changed");
  }
  requireMatch(!timeouts.length, "timed out twice at " + [...timeouts, ...missedPages].join(", "));
  return missedPages;
}

if (import.meta.main) {
  const [mode = "--check", option] = process.argv.slice(2);
  requireMatch(process.argv.length <= 4 && ["--check", "--update"].includes(mode)
    && (option === undefined || (mode === "--update" && option === "--warn-page-timeout=US-IL")),
    "expected --check or --update [--warn-page-timeout=US-IL]");
  const records = parseJson(readFileSync(new URL("../src/registry/state-mdl/authorities.json", import.meta.url)));
  if (mode === "--update") {
    const missed = await monitorSources(records, fetch, { warnPageTimeout: option?.split("=")[1] });
    console.log("State mobile license certificate downloads verified");
    for (const page of missed) {
      console.warn("::warning::Publication check incomplete. Timed out twice at " + page
        + ". The pinned download matched. Check the page manually for a replacement link.");
    }
  } else {
    await checkSnapshot(records);
    console.log("State mobile license certificates verified offline");
  }
}
