export const sources = [
  ["universal-verify", "Universal Verify", "Mobile license issuer certificates", ["trust-list.json", "release.json", "LICENSE.txt"]],
  ["state-mdl", "Issuing jurisdictions", "Mobile license issuer certificates", ["authorities.json"]],
  ["crl", "Issuing jurisdictions", "Mobile license signer certificate revocations", ["lists.json", "release.json"]],
  ["vci", "VCI Directory", "SMART Health Card signing keys", ["vci_snapshot.json", "vci_snapshot.sig", "vci_snapshot.crt", "release.json"]],
  ["dotgov", "CISA", "Government domain registration", ["domains.json", "release.json"]],
  ["ror", "Research Organization Registry", "Organization domains", ["domains.json", "release.json"]],
  ["fdic", "FDIC BankFind", "Bank website hosts", ["domains.json", "release.json"]],
];

export const publicRegistryPaths = sources.flatMap(([id, , , files]) => files.map(name => "registry/" + id + "/" + name));
