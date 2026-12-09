import { describe, expect, it } from "vitest";
import { bundleToHtml, createAnalysisBundle, objectsToCsvBundleFile } from "./analysisBundle";

describe("self-contained analysis bundles", () => {
  it("includes recoverable contents for every file and the manifest", () => {
    const files = [
      objectsToCsvBundleFile("measurements.csv", [{ site: "Café & creek", value: 2.5 }]),
      { path: "notes.txt", mediaType: "text/plain", content: "Line one\nLine two <&>" },
    ];
    const bundle = createAnalysisBundle({ title: "Evaluation <test>", source: "study.csv", files });
    const html = bundleToHtml(bundle);
    const downloads = [...html.matchAll(/<a download="([^"]+)" href="([^"]+)">/g)].map((match) => ({
      name: match[1],
      content: decodeURIComponent(match[2].slice(match[2].indexOf(",") + 1)),
    }));
    expect(downloads).toHaveLength(3);
    expect(JSON.parse(downloads.find((file) => file.name === "manifest.json")!.content)).toEqual(bundle.manifest);
    for (const file of files) expect(downloads.find((download) => download.name === file.path)?.content).toBe(file.content);
    expect(bundle.manifest.files[0].bytes).toBe(new TextEncoder().encode(files[0].content).byteLength);
    expect(html).toContain("Evaluation &lt;test&gt;");
  });

  it("escapes HTML metadata and CSV headers, multiline values and missing numbers", () => {
    const file = objectsToCsvBundleFile('notes"<.csv', [
      { "name, label": 'A "quoted"\r\nvalue', absent: Number.NaN, zero: 0 },
      { "name, label": "", absent: Number.POSITIVE_INFINITY, zero: 0 },
    ]);
    expect(file.content).toBe('"name, label",absent,zero\n"A ""quoted""\r\nvalue",,0\n,,0');
    const bundle = createAnalysisBundle({ title: "<script>bad</script>", source: "<img src=x>", files: [file] });
    const html = bundleToHtml(bundle);
    expect(html).not.toContain("<script>");
    expect(html).not.toContain("<img src=x>");
    expect(html).toContain('download="notes&quot;&lt;.csv"');
  });

  it("preserves known CSV columns when an evaluation has no eligible rows", () => {
    expect(objectsToCsvBundleFile("pairs.csv", [], ["time", "reference", "sensor"]).content)
      .toBe("time,reference,sensor");
  });
});
