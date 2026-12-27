const fs = require("node:fs/promises");

const DEFAULT_GIST_URL =
  "https://gist.githubusercontent.com/huangxd-/efef37c0c3d7962d44fc02926e911362/raw/logvar-danmu.js";
const DEFAULT_WIDGETS_FILE = "widgets.fwd";
const TARGET_WIDGET_ID = "forward.auto.danmu";
const SOURCE_WIDGET_ID = "forward.auto.danmu2";
const VERSION_PATTERN = /^\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?$/;

function fail(message) {
  throw new Error(message);
}

async function readGistSource() {
  const localFile = process.env.DANMU_WIDGET_GIST_FILE;
  if (localFile) {
    return fs.readFile(localFile, "utf8");
  }

  const url = process.env.DANMU_WIDGET_GIST_URL || DEFAULT_GIST_URL;
  const response = await fetch(url, {
    headers: {
      "Cache-Control": "no-cache",
      "User-Agent": "ForwardWidgets-danmu-version-sync",
    },
  });

  if (!response.ok) {
    fail(`Failed to download danmu widget: HTTP ${response.status}`);
  }

  return response.text();
}

function resolveMetadataVersion(source) {
  const metadataMatch = /WidgetMetadata\s*=\s*\{/.exec(source);
  if (!metadataMatch) {
    fail("WidgetMetadata was not found in the danmu widget bundle");
  }

  const metadata = source.slice(metadataMatch.index, metadataMatch.index + 4096);
  const idMatch = metadata.match(/id:"([^"]+)"/);
  if (!idMatch || idMatch[1] !== SOURCE_WIDGET_ID) {
    fail(`Unexpected danmu widget id: ${idMatch ? idMatch[1] : "missing"}`);
  }

  const versionMatch = metadata.match(
    /version:(?:"([^"]+)"|([A-Za-z_$][\w$]*))/,
  );
  if (!versionMatch) {
    fail("WidgetMetadata.version was not found");
  }

  let version = versionMatch[1];
  if (!version) {
    const variableName = versionMatch[2];
    const escapedName = variableName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const declarations = source.slice(0, metadataMatch.index);
    const declarationPattern = new RegExp(
      `(?:var|let|const)\\s+${escapedName}\\s*=\\s*["']([^"']+)["']`,
      "g",
    );
    let declarationMatch;

    while (
      (declarationMatch = declarationPattern.exec(declarations)) !== null
    ) {
      version = declarationMatch[1];
    }
  }

  if (!version || !VERSION_PATTERN.test(version)) {
    fail(`Invalid danmu widget version: ${version || "missing"}`);
  }

  return version;
}

async function writeOutputs(values) {
  if (process.env.GITHUB_OUTPUT) {
    const lines = Object.entries(values)
      .map(([key, value]) => `${key}=${value}`)
      .join("\n");
    await fs.appendFile(process.env.GITHUB_OUTPUT, `${lines}\n`, "utf8");
  }

  if (process.env.GITHUB_STEP_SUMMARY) {
    const summary = [
      "## Danmu v2 widget version sync",
      "",
      `- Previous version: \`${values.previous_version}\``,
      `- Gist version: \`${values.version}\``,
      `- Changed: \`${values.changed}\``,
      "",
    ].join("\n");
    await fs.appendFile(process.env.GITHUB_STEP_SUMMARY, summary, "utf8");
  }
}

async function main() {
  const source = await readGistSource();
  const latestVersion = resolveMetadataVersion(source);
  const widgetsFile = process.env.WIDGETS_FILE || DEFAULT_WIDGETS_FILE;
  const gistUrl = process.env.DANMU_WIDGET_GIST_URL || DEFAULT_GIST_URL;
  const manifest = JSON.parse(await fs.readFile(widgetsFile, "utf8"));

  if (!Array.isArray(manifest.widgets)) {
    fail(`${widgetsFile} does not contain a widgets array`);
  }

  const matches = manifest.widgets.filter(
    (widget) => widget.id === TARGET_WIDGET_ID,
  );
  if (matches.length !== 1) {
    fail(`Expected exactly one ${TARGET_WIDGET_ID} entry in ${widgetsFile}`);
  }

  const widget = matches[0];
  const previousVersion = String(widget.version || "");
  const changed = widget.version !== latestVersion || widget.url !== gistUrl;

  if (changed) {
    widget.version = latestVersion;
    widget.url = gistUrl;
    await fs.writeFile(
      widgetsFile,
      `${JSON.stringify(manifest, null, 2)}\n`,
      "utf8",
    );
  }

  await writeOutputs({
    changed: String(changed),
    version: latestVersion,
    previous_version: previousVersion,
  });

  if (changed) {
    console.log(
      `Updated ${TARGET_WIDGET_ID}: ${previousVersion} -> ${latestVersion}`,
    );
  } else {
    console.log(`${TARGET_WIDGET_ID} is already at ${latestVersion}`);
  }
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
