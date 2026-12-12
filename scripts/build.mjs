import { build } from "esbuild";
import { mkdir, readdir, readFile } from "node:fs/promises";

const files = (await readdir("public", { recursive: true })).sort();
const assets = {};
for (const name of files) {
  if (!/\.(?:html|js|css|svg|log)$/.test(name)) continue;
  assets["/" + name] = (await readFile("public/" + name)).toString("utf8");
}
await mkdir("dist/server", { recursive: true });
await build({
  entryPoints: ["server/worker.mjs"], outfile: "dist/server/index.js", bundle: true, platform: "browser", format: "esm",
  target: "es2022", minify: true, legalComments: "eof",
  define: { BUILD_ASSETS: JSON.stringify(assets) },
});
