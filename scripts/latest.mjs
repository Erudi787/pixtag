// Writes latest.json, which tells installed copies of pixtag about this version. Attach
// it to the release on GitHub, next to the installer. Run it after `npm run release`.
import { readFileSync, writeFileSync } from "node:fs";

const { version } = JSON.parse(readFileSync("package.json", "utf8"));
const folder = "src-tauri/target/release/bundle/nsis";
const installer = `pixtag_${version}_x64-setup.exe`;
const latest = {
  version,
  pub_date: new Date().toISOString(),
  platforms: {
    "windows-x86_64": {
      signature: readFileSync(`${folder}/${installer}.sig`, "utf8"),
      url: `https://github.com/Erudi787/pixtag/releases/download/v${version}/${installer}`,
    },
  },
};
writeFileSync(`${folder}/latest.json`, JSON.stringify(latest, null, 2) + "\n");
console.log(`Wrote ${folder}/latest.json for ${version}`);
