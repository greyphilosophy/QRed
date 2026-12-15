import { table3Candidate } from "../../scripts/level1/managed/policy.js";
import { restrictedRegistryStatus } from "../registry/sync.js";
import authorities from "../trustedAuthorities.json" with { type: "json" };
import { moduleEvidence } from "./module.js";
import { pins } from "./assets.js";
import { locked, profile, verificationOnly } from "./profile.js";

const common = {
  inventory: "I checked the browser build, Wasm engine, OS and hardware against the deployment inventory.",
  release: "I authenticated this distribution and its version independently, including the account and registry pins.",
  build: "I compared the unchanged module, toolchain and build evidence with security policy §11.1.",
  tests: "I repeated positive and negative tests on the target device for every service in scope.",
  keys: "I reviewed key origin, entry, export, access controls, disposal and entropy for the services in scope.",
};

export function environmentReview(agent, port, responses) {
  const candidate = table3Candidate(agent);
  const basis = port ? "user-port-review" : candidate ? "table-3-review" : "unassessed";
  const questions = { ...common, ...(port ? {
    platform: "I documented general-purpose hardware and a listed or compatible OS under CMVP §7.9.2.",
    compatibility: "I documented the port, Wasm compatibility and remaining risks for the deployment owner.",
  } : candidate ? { exact: "The inventory matches every detail of the Table 3 entry shown here." } : {}) };
  const checks = Object.fromEntries(Object.keys(questions).map(key => [key, responses[key] === true]));
  const complete = basis !== "unassessed" && Object.values(checks).every(Boolean);
  return { questions, record: { basis, candidate, operatorChecks: checks, checklistComplete: complete,
    hardwareAttestedByBrowser: false, portAffirmedByQRed: false, approvalRequired: true } };
}

export function deploymentEvidence(port, responses) {
  if (profile !== "restricted" && !verificationOnly) throw new Error("Restricted session required");
  const commit = import.meta.env.QRED_BUILD_ID;
  return {
    schema: "qred-restricted-evidence-v1", scope: "Main tab, including startup. Separate scanner workers excluded.",
    recordedUTC: new Date().toISOString(), validatedDeployment: false, deploymentAuthorized: false,
    build: { commit: /^[a-f0-9]{40}$/.test(commit) ? commit : null, locked, profile, pins },
    module: moduleEvidence(),
    environment: verificationOnly ? { basis: "capability-checks", coverageAssessed: false } : environmentReview(navigator.userAgent, port, responses).record,
    services: {
      local: verificationOnly ? "Ed25519 v3 verification and SHA-256" : "Ed25519 v3 generation, derivation, signing and verification. SHA-256.",
      account: { verification: "Ed25519 v4 pages and PDF receipts", authorityIds: Object.keys(authorities),
        issuance: "blocked", workersSigningCoverage: "unestablished" },
      registry: restrictedRegistryStatus(), mlDsa: "blocked", fallback: "blocked",
    },
    limitations: verificationOnly ? {
      scope: "Public verification only. No key generation, derivation, signing or signing entropy claim.",
      integrity: "Web Crypto bootstrap and module SHA-256 recheck. Authenticate the release and trust anchors independently.",
      report: "Unsigned browser observations. No assertion about operating environment or CMVP coverage.",
    } : {
      entropy: "Browser randomness. No minimum strength established. No credit for user input.",
      keys: "Plaintext seed import and export. Provenance, memory isolation and erasure require separate evidence.",
      integrity: "Web Crypto checks asset digests. Independently authenticate the application, pins and release floor.",
      report: "Unsigned browser observations and operator statements. The local clock and inventory require independent review.",
    },
  };
}
