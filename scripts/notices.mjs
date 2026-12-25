// Collects the licences of everything that ends up in the app, as they require.
// Run with `npm run notices` after changing dependencies.
import { execFileSync } from "node:child_process";
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = dirname(dirname(fileURLToPath(import.meta.url)));

/** The licence texts in a folder. */
function licences(folder) {
  return readdirSync(folder, { withFileTypes: true })
    .filter((entry) => entry.isFile() && /^(licen[cs]e|copying|notice|unlicense)/i.test(entry.name))
    .map((entry) => readFileSync(join(folder, entry.name), "utf8").replace(/\r\n?/g, "\n").trim());
}

function rustPackages() {
  const args = ["metadata", "--format-version", "1", "--locked"];
  args.push("--filter-platform", "x86_64-pc-windows-msvc");
  const options = { cwd: join(root, "src-tauri"), maxBuffer: 2 ** 28, encoding: "utf8" };
  const { packages, resolve } = JSON.parse(execFileSync("cargo", args, options));
  const byId = new Map(packages.map((entry) => [entry.id, entry]));
  const nodes = new Map(resolve.nodes.map((node) => [node.id, node]));
  const found = new Set();
  const visit = (id) => {
    // Macros only run while building.
    if (found.has(id) || byId.get(id).targets.some((t) => t.kind.includes("proc-macro"))) return;
    found.add(id);
    for (const dep of nodes.get(id).deps) {
      if (dep.dep_kinds.some(({ kind }) => kind === null)) visit(dep.pkg);
    }
  };
  visit(resolve.root);
  found.delete(resolve.root);
  return [...found].map((id) => {
    const { name, version, license, repository, authors, manifest_path } = byId.get(id);
    return { name, version, license, repository, authors, texts: licences(dirname(manifest_path)) };
  });
}

function webPackages() {
  const { packages } = JSON.parse(readFileSync(join(root, "package-lock.json"), "utf8"));
  return Object.entries(packages)
    .filter(([path, entry]) => path && !entry.dev && !entry.optional)
    .map(([path, { version, license }]) => ({
      name: path.replace(/^.*node_modules\//, ""),
      version,
      license,
      texts: licences(join(root, path)),
    }));
}

const all = [...rustPackages(), ...webPackages()].sort((a, b) => a.name.localeCompare(b.name));
/** Many packages share the same text, which is only written once. */
const users = new Map();
for (const { name, version, texts } of all) {
  for (const text of texts) users.set(text, [...(users.get(text) ?? []), `${name} ${version}`]);
}
const line = "=".repeat(80);
const list = all.map(({ name, version, license, repository, authors, texts }) => {
  const by = texts.length === 0 && authors?.length ? `, by ${authors.join(", ")}` : "";
  return `${name} ${version}: ${license ?? "see its text below"}${by}${repository ? `\n  ${repository}` : ""}`;
});
const texts = [...users].map(([text, names]) => `${line}\n${names.join(", ")}\n${line}\n\n${text}`);
const output = `pixtag includes these open source packages. Thank you to everyone who makes them.\n\n${list.join("\n")}\n\n${texts.join("\n\n")}\n`;
writeFileSync(join(root, "THIRD-PARTY-NOTICES.txt"), output);

const bare = all.filter((entry) => entry.texts.length === 0);
console.log(`${all.length} packages, ${users.size} different texts, ${bare.length} without a text`);
console.log([...new Set(all.map((entry) => entry.license))].sort().join("\n"));
