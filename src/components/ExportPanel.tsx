import { useStore } from "../store";
import { canBeTransparent } from "../lib/imageExport";
import type { Aspect, ExportSettings, ImageFormat } from "../types";
import { Check, Hint, Row, Section, Segmented, Select, Slider } from "./ui";

const SIZES = [1000, 1500, 2000, 2500, 3000];

export function ExportPanel({ which, showMargin = true, showSubfolder = true }: { which: "export" | "photoExport"; showMargin?: boolean; showSubfolder?: boolean }) {
  const exp = useStore((s) => s.prefs[which]);
  const setPrefs = useStore((s) => s.setPrefs);
  const update = (patch: Partial<ExportSettings>) => setPrefs((p) => ({ [which]: { ...p[which], ...patch } }));
  const transparentLost = exp.background === "transparent" && !canBeTransparent(exp.format);

  return (
    <Section title="Picture output">
      <Row label="Format">
        <Segmented<ImageFormat>
          value={exp.format}
          onChange={(format) => update({ format })}
          options={[
            { value: "jpeg", label: "JPEG", title: "Smallest files with a solid background. Best for Squarespace product pages." },
            { value: "webp", label: "WebP", title: "Small files and supports transparency." },
            { value: "png", label: "PNG", title: "Lossless and supports transparency, but large files." },
          ]}
        />
      </Row>
      {exp.format !== "png" && (
        <Row label="Quality">
          <Slider value={exp.quality} min={50} max={100} step={1} onChange={(quality) => update({ quality })} />
        </Row>
      )}
      <Row label="Size">
        <Select<number>
          value={exp.longEdge}
          onChange={(longEdge) => update({ longEdge })}
          options={SIZES.map((v) => ({ value: v, label: `${v} px${v === 2500 ? " (Squarespace)" : ""}` }))}
        />
      </Row>
      <Row label="Shape">
        <Select<Aspect>
          value={exp.aspect}
          onChange={(aspect) => update({ aspect })}
          options={[
            { value: "1:1", label: "Square 1:1" },
            { value: "4:5", label: "Portrait 4:5" },
            { value: "3:4", label: "Portrait 3:4" },
            { value: "2:3", label: "Portrait 2:3" },
            { value: "3:2", label: "Landscape 3:2" },
            { value: "16:9", label: "Banner 16:9" },
          ]}
        />
      </Row>
      <Row label="Background">
        <div className="inline">
          <Segmented
            value={exp.background}
            onChange={(background) => update({ background })}
            options={[
              { value: "white", label: "White" },
              { value: "color", label: "Color" },
              { value: "transparent", label: "None" },
            ]}
          />
          {exp.background === "color" && (
            <input type="color" value={exp.backgroundColor} onChange={(e) => update({ backgroundColor: e.target.value })} />
          )}
        </div>
      </Row>
      {transparentLost && <Hint>JPEG can't be see-through, so it will be saved on white. Pick WebP or PNG to keep transparency.</Hint>}
      {showMargin && (
        <Row label="Margin">
          <Slider value={exp.marginPct} min={0} max={25} step={1} onChange={(marginPct) => update({ marginPct })} format={(v) => `${v}%`} />
        </Row>
      )}
      {showSubfolder && (
        <Check checked={exp.subfolderPerModel} onChange={(subfolderPerModel) => update({ subfolderPerModel })}>
          Put each product's pictures in its own folder
        </Check>
      )}
      <Hint>Squarespace recommends images 1500–2500 px wide. Keep all product images the same shape so your store grid lines up.</Hint>
    </Section>
  );
}
