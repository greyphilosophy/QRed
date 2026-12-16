import { check, plain, record } from "./profile.js";

export const purposes = ["revocation", "suspension", "refresh"];
export const terseLength = 131072;

export function listId(value) {
  const url = new URL(plain(value));
  check(url.protocol === "https:" && url.href === value && !url.username && !url.password && !value.includes("#"));
  return value;
}

function entry(value) {
  record(value, ["type", "statusPurpose", "statusListCredential", "statusListIndex"], ["id", "statusSize"]);
  const { statusPurpose: purpose, statusListIndex: index, statusListCredential: id } = value;
  check(value.type === "BitstringStatusListEntry" && purposes.includes(purpose));
  check(value.statusSize === undefined || value.statusSize === 1);
  check(typeof index === "string" && /^[0-9]+$/.test(plain(index)));
  if (value.id !== undefined) check(new URL(plain(value.id)).href === value.id && value.id !== id);
  return { purpose, id: listId(id), index: Number(index) };
}

export function statusEntries(value, allowTerse = false) {
  if (value === undefined) return [];
  if (allowTerse && value?.type === "TerseBitstringStatusListEntry") {
    record(value, ["type", "terseStatusListBaseUrl", "terseStatusListIndex"]);
    const base = listId(value.terseStatusListBaseUrl), index = value.terseStatusListIndex;
    check(!base.includes("?") && !base.endsWith("/") && Number.isSafeInteger(index) && index >= 0);
    return purposes.map(purpose => ({ purpose, id: base + "/" + purpose + "/" + Math.floor(index / terseLength),
      index: index % terseLength, terse: true }));
  }
  const values = Array.isArray(value) ? value : [value];
  check(values.length > 0 && values.length <= purposes.length);
  const entries = values.map(entry);
  check(new Set(entries.map(e => e.purpose)).size === entries.length);
  const ids = values.map(item => item.id).filter(id => id !== undefined);
  check(new Set(ids).size === ids.length);
  return entries;
}

export function evaluateStatus(result, lists, now) {
  if (result.proofValid !== true) return [];
  return (result.statusEntries ?? []).map(({ purpose, id, index, terse, partitionBits = terseLength }) => {
    const matches = lists.filter(list => list.id === id && list.issuer === result.issuer &&
      list.publicKeyMultibase === result.publicKeyMultibase && list.purposes.includes(purpose));
    const [list] = matches;
    if (matches.length !== 1 || list.withheldAt || now < list.from || (terse && list.bits.length * 8 !== partitionBits) ||
        !Number.isSafeInteger(index) || index < 0 || index >= list.bits.length * 8) {
      return { purpose, state: "unavailable" };
    }
    const set = Boolean(list.bits.at(Math.floor(index / 8)) & (128 >> (index % 8)));
    const stale = now >= list.deadline || list.issued < result.created;
    return { purpose, state: stale ? "stale" : set ? "set" : "unset", lastSet: set,
      id, issued: list.issued, deadline: list.deadline };
  });
}
