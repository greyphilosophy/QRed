import { copyFileSync, mkdtempSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export function writeRegistrySnapshot(directory, files, release, replace = renameSync) {
  const stage = mkdtempSync(join(directory, ".update-"));
  const replaced = [], failures = [];
  try {
    const entries = [...Object.entries(files), ["release.json", JSON.stringify(release, null, 2) + "\n"]];
    const staged = entries.map(([name, bytes]) => {
      const dest = join(directory, name), temp = join(stage, name), backup = temp + ".bak";
      writeFileSync(temp, bytes);
      copyFileSync(dest, backup);
      return { dest, temp, backup };
    });
    for (const file of staged) {
      replace(file.temp, file.dest);
      replaced.push(file);
    }
  } catch (error) {
    for (const { backup, dest } of replaced.reverse()) {
      try { replace(backup, dest); }
      catch (failure) { failures.push(failure); }
    }
    if (failures.length) {
      throw new AggregateError([error, ...failures], "Registry rollback incomplete. Find recovery files in " + stage);
    }
    throw error;
  } finally {
    if (!failures.length) rmSync(stage, { recursive: true, force: true });
  }
}
