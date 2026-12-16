import { build } from "esbuild";

export async function buildValidator() {
  const result = await build({
    entryPoints: ["src/cli/validate.ts"],
    outfile: "dist/validate.cjs",
    platform: "node",
    target: "node18",
    format: "cjs",
    bundle: true,
    minify: true,
    metafile: true,
    write: false,
  });
  return { file: result.outputFiles[0], inputs: Object.keys(result.metafile.inputs) };
}
