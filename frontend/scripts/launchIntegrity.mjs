import assert from "node:assert/strict";

// Pin the generated entry modules, preload links and styles to the launch page.
export function pinLaunchAssets(html, digest) {
  let scripts = 0, styles = 0;
  const result = html.replace(/<(script|link)\b[^>]*>/gi, (tag, element) => {
    const script = element === "script";
    if (script ? !/\ssrc=/.test(tag) : !/\srel="(?:modulepreload|stylesheet)"/.test(tag)) return tag;
    const path = tag.match(/\s(?:src|href)="(\/assets\/[\w.-]+\.(?:m?js|css))"/)?.[1];
    assert(path && !/\sintegrity=/.test(tag), "Unexpected launch asset " + tag);
    if (script) scripts++;
    else if (path.endsWith(".css")) styles++;
    return tag.replace(/^<\w+/, start => start + ' integrity="' + digest(path) + '"');
  });
  assert(scripts && styles, "Missing generated launch assets");
  return result;
}
