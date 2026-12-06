import { fileURLToPath } from "node:url";

/**
 * The package's own directory: the parent of the directory holding this module. In a checkout
 * this module is `src/package-dir.ts`, and in the published package it is bundled into
 * `dist/cli.js`; both sit one level below the package root, so `assets/` and `schema/` are found
 * the same way from either. Keep this module directly under `src/`.
 */
export const PACKAGE_DIR = fileURLToPath(new URL("../", import.meta.url));
