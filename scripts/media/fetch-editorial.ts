/** Download licensed Unsplash editorial photographs. No runtime hotlinks or API key. */
import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile, rename } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("../../", import.meta.url));
const OUTPUT = resolve(ROOT, "public/images/editorial");
const photos = [
  { name: "landing", photo: "photo-1534438327276-14e5300c3a48", description: "Training equipment in a dark gym" },
  { name: "upper-body", photo: "photo-1534258936925-c58bed479fcb", description: "Athlete training upper-body strength in a gym" },
  { name: "lower-body", photo: "photo-1517836357463-d25dfeac3438", description: "Athletic strength training on the gym floor" },
  { name: "push", photo: "photo-1571019613454-1cb2f99b2d8b", description: "Athlete performing a focused strength session" },
  { name: "pull", photo: "photo-1434596922112-19c563067271", description: "Athlete moving through a training session" },
  { name: "recovery", photo: "photo-1544367567-0f2fcb009e0b", description: "Mobility and mindful recovery practice" },
];

function dimensions(bytes: Uint8Array): { width: number; height: number } {
  if (bytes[0] !== 0xff || bytes[1] !== 0xd8 || bytes[2] !== 0xff) throw new Error("Expected a JPEG photograph");
  const buffer = Buffer.from(bytes);
  for (let offset = 2; offset + 8 < buffer.length;) {
    if (buffer[offset] !== 0xff) throw new Error("Invalid JPEG marker");
    const marker = buffer[offset + 1];
    offset += 2;
    if (marker === 0xd9 || marker === 0xda) break;
    const length = buffer.readUInt16BE(offset);
    if (length < 2 || offset + length > buffer.length) throw new Error("Truncated JPEG");
    if ([0xc0, 0xc1, 0xc2, 0xc3, 0xc5, 0xc6, 0xc7, 0xc9, 0xca, 0xcb, 0xcd, 0xce, 0xcf].includes(marker)) {
      const height = buffer.readUInt16BE(offset + 3), width = buffer.readUInt16BE(offset + 5);
      if (Math.max(width, height) < 1600) throw new Error("Editorial photo is below the required resolution");
      return { width, height };
    }
    offset += length;
  }
  throw new Error("JPEG has no dimensions");
}

async function download(url: string): Promise<Uint8Array> {
  for (let attempt = 0; attempt < 5; attempt++) {
    try {
      const response = await fetch(url, { signal: AbortSignal.timeout(45_000) });
      if (!response.ok) throw new Error(`Photo request returned HTTP ${response.status}`);
      if (!response.headers.get("content-type")?.startsWith("image/jpeg")) throw new Error("Photo response is not JPEG");
      const bytes = new Uint8Array(await response.arrayBuffer());
      dimensions(bytes);
      return bytes;
    } catch (error) {
      if (attempt === 4) throw error;
      await new Promise<void>(done => setTimeout(done, Math.min(1000 * 2 ** attempt, 8000)));
    }
  }
  throw new Error("Photo download failed");
}

async function main() {
  await mkdir(OUTPUT, { recursive: true });
  const assets = [];
  // Deliberately sequential: six images need no CDN request burst.
  for (const photo of photos) {
    const sourceUrl = `https://images.unsplash.com/${photo.photo}?auto=format&fit=max&w=2200&q=90&fm=jpg`;
    const localPath = `/images/editorial/${photo.name}.jpg`;
    const destination = resolve(ROOT, `public${localPath}`);
    let bytes: Uint8Array;
    try { bytes = await readFile(destination); dimensions(bytes); }
    catch {
      bytes = await download(sourceUrl);
      await mkdir(dirname(destination), { recursive: true });
      await writeFile(`${destination}.part`, bytes);
      await rename(`${destination}.part`, destination);
    }
    assets.push({
      id: photo.name,
      local_path: localPath,
      source_url: sourceUrl,
      source_provider: "Unsplash",
      source_photo_id: photo.photo,
      license: "Unsplash License",
      license_url: "https://unsplash.com/license",
      photographer: null,
      attribution_note: "Photographer identity is not exposed by the verified image CDN response; do not invent an attribution.",
      description_en: photo.description,
      ...dimensions(bytes),
      bytes: bytes.length,
      sha256: createHash("sha256").update(bytes).digest("hex"),
    });
    console.log(`${localPath}: verified JPEG, ${bytes.length.toLocaleString("en-US")} bytes`);
  }
  await writeFile(resolve(OUTPUT, "manifest.json"), JSON.stringify({
    source: "https://images.unsplash.com/",
    license_url: "https://unsplash.com/license",
    assets,
  }, null, 2) + "\n", "utf8");
  await writeFile(resolve(OUTPUT, "LICENSE.md"), "# Unsplash editorial photographs\n\nThese six photographs were downloaded from the exact Unsplash CDN URLs recorded\nin `manifest.json`. They are distributed under the [Unsplash License](https://unsplash.com/license):\nphotographs can be downloaded, copied, modified, distributed, and used for free,\nincluding commercially. Do not sell unmodified copies or build a competing image\nservice. Attribution is appreciated; the CDN responses do not identify the photographers,\nso no photographer names are invented. No endorsement by a depicted person is implied.\n\nRun `npx tsx scripts/media/fetch-editorial.ts` to verify or restore local files.\n", "utf8");
  console.log(`Verified ${assets.length} local high-resolution photographs.`);
}

main().catch(error => { console.error(error instanceof Error ? error.message : "Editorial download failed"); process.exitCode = 1; });
