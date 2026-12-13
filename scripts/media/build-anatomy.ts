/** Vendor the MIT-licensed react-body-highlighter model without a runtime CDN. */
import { readFile, mkdir, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("../../", import.meta.url));
const sourceRoot = resolve(ROOT, "node_modules/react-body-highlighter");
const labels: Record<string, string> = {
  chest: "Chest", core: "Core", biceps: "Biceps", triceps: "Triceps",
  shoulders: "Shoulders", quads: "Quadriceps", calves: "Calves", back: "Back",
  glutes: "Glutes", hamstrings: "Hamstrings",
};
const mapping: Record<string, string> = {
  CHEST: "chest", OBLIQUES: "core", ABS: "core", BICEPS: "biceps",
  TRICEPS: "triceps", FRONT_DELTOIDS: "shoulders", BACK_DELTOIDS: "shoulders",
  QUADRICEPS: "quads", CALVES: "calves", LEFT_SOLEUS: "calves", RIGHT_SOLEUS: "calves",
  TRAPEZIUS: "back", UPPER_BACK: "back", LOWER_BACK: "back", GLUTEAL: "glutes", HAMSTRING: "hamstrings",
};

function groups(source: string) {
  const grouped = new Map<string, string[]>();
  for (const match of source.matchAll(/muscle: MuscleType\.(\w+),\s+svgPoints: \[([\s\S]*?)\],/g)) {
    const key = mapping[match[1]] ?? "base";
    const points = [...match[2].matchAll(/'([^']+)'/g)].map(item => item[1].trim());
    if (!points.length) throw new Error(`No SVG geometry for ${match[1]}`);
    grouped.set(key, [...(grouped.get(key) ?? []), ...points]);
  }
  if (grouped.size < 5) throw new Error("The upstream anatomy source format changed");
  return [...grouped].map(([key, polygons]) => {
    const attributes = key === "base" ? 'class="anatomy-base" aria-hidden="true"' : `class="muscle-region" data-muscle="${key}" tabindex="0" role="button" aria-pressed="${key === "chest"}" aria-label="${labels[key]}"`;
    return `<g ${attributes}>${polygons.map(points => `<polygon points="${points}"/>`).join("")}</g>`;
  }).join("");
}

async function main() {
  const source = await readFile(resolve(sourceRoot, "src/assets/index.ts"), "utf8");
  const parts = source.split("export const posteriorData");
  if (parts.length !== 2) throw new Error("Missing upstream front/back model data");
  const front = groups(parts[0]), back = groups(parts[1]);
  const output = resolve(ROOT, "public/anatomy");
  await mkdir(output, { recursive: true });
  for (const [view, markup] of [["front", front], ["back", back]]) {
    await writeFile(resolve(output, `${view}.svg`), `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 200" role="img" aria-label="${view === "front" ? "Anterior" : "Posterior"} muscle anatomy"><title>Muscle anatomy — react-body-highlighter</title><style>polygon{fill:#c5cdb8;stroke:#fff;stroke-width:.45}</style>${markup}</svg>\n`, "utf8");
  }
  await writeFile(resolve(output, "LICENSE.txt"), (await readFile(resolve(sourceRoot, "LICENSE"), "utf8")).replace(/\r\n/g, "\n").trimEnd() + "\n", "utf8");
  await writeFile(resolve(output, "manifest.json"), JSON.stringify({
    package: "react-body-highlighter", version: "2.0.5", license: "MIT", copyright: "Copyright (c) 2020 GV79",
    source_url: "https://github.com/GV79/react-body-highlighter/blob/master/src/assets/index.ts",
    upstream_geometry_credit: "react-native-body-highlighter by HichamELBSI, as credited by react-body-highlighter",
    assets: ["/anatomy/front.svg", "/anatomy/back.svg"],
    adaptation: "Original polygon coordinates preserved; grouped into training muscle categories with accessible keyboard controls.",
    purpose: "Training muscle selection; not a diagnostic anatomical chart.",
  }, null, 2) + "\n", "utf8");
  const svg = `<svg class="body-map" viewBox="0 0 100 200" role="group" aria-label="Interactive muscle map. Select a muscle or use the menu." data-i18n-label="mapLabel"><title>Muscle anatomy — react-body-highlighter (MIT)</title><g id="frontMuscles">${front}</g><g id="backMuscles" style="display:none">${back}</g></svg>`;
  const path = resolve(ROOT, "demo/ui-preview.html");
  let html = await readFile(path, "utf8");
  const marked = /<!-- ANATOMY_MAP_START -->[\s\S]*?<!-- ANATOMY_MAP_END -->/;
  const pattern = marked.test(html) ? marked : /<svg class="body-map"[\s\S]*?<\/svg>/;
  if (!pattern.test(html)) throw new Error("Missing anatomy mount in standalone demo");
  html = html.replace(pattern, `<!-- ANATOMY_MAP_START -->${svg}<!-- ANATOMY_MAP_END -->`);
  await writeFile(path, html.replace(/\r\n/g, "\n"), "utf8");
  console.log("Vendored front/back anatomy and updated standalone demo with licensed, keyboard-accessible model geometry.");
}

main().catch(error => { console.error(error instanceof Error ? error.message : "Anatomy build failed"); process.exitCode = 1; });
