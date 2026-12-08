// Bundles engine/ + @apexdevtools/apex-parser into one browser script for the LWC.
// Output: force-app/main/default/staticresources/ApexNarrator.js  (sets window.ApexNarrator)
import { build } from "esbuild";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";

const out = "force-app/main/default/staticresources/ApexNarrator.js";
await build({
  entryPoints: ["engine/index.mjs"],
  bundle: true,
  format: "iife",
  globalName: "ApexNarrator",
  platform: "browser",
  target: "es2020",
  minify: true,
  keepNames: true, // the engine checks parser context class names
  legalComments: "eof",
  outfile: out,
});
// Make sure the global lands on window when loaded via loadScript
const code = readFileSync(out, "utf8");
const { version } = await import("../engine/index.mjs");
const notice = `/*! Org Narrator engine v${version}
 * Includes @apexdevtools/apex-parser (https://github.com/apex-dev-tools/apex-parser) and the ANTLR 4
 * JavaScript runtime (https://github.com/antlr/antlr4), both BSD 3-Clause License, Copyright (c) Apex Dev
 * Tools Team and Copyright (c) The ANTLR Project. Redistribution and use in source and
 * binary forms, with or without modification, are permitted provided the BSD 3-Clause conditions
 * are met; see the full license at the repository above. */
`;
writeFileSync(out, notice + code + "\nwindow.ApexNarrator = ApexNarrator;\n");
console.log("Built", out, (code.length / 1024).toFixed(0) + " KB");

// The same parser for a Web Worker (engine/worker.mjs): no window global, answers postMessage.
// Not packaged: Lightning Web Security refuses workers, so it's built for the Chrome extension only.
mkdirSync("dist", { recursive: true });
const workerOut = "dist/NarratorWorker.js";
await build({
  entryPoints: ["engine/worker.mjs"],
  bundle: true,
  format: "iife",
  platform: "browser",
  target: "es2020",
  minify: true,
  keepNames: true, // the engine checks parser context class names
  legalComments: "eof",
  outfile: workerOut,
});
const workerCode = readFileSync(workerOut, "utf8");
writeFileSync(workerOut, notice + workerCode);
console.log("Built", workerOut, (workerCode.length / 1024).toFixed(0) + " KB");
