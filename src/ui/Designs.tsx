import { useState } from "preact/hooks";
import { DESIGNS } from "../designs/index.ts";
import { DEMO_SCREENS, type DemoScreen } from "./demo.ts";
import { designText, ui } from "./i18n.ts";

// Gallery: every design side by side, each screen rendered in a phone-sized iframe.

export function Designs({ onBack }: { onBack: () => void }) {
  const [screen, setScreen] = useState<DemoScreen>("play");
  const base = `${location.pathname}`;
  return (
    <div class="gallery">
      <header class="gallery__head">
        <button type="button" class="gallery__back" onClick={onBack}>
          ← {ui.back}
        </button>
        <h1 class="gallery__title">{ui.designs}</h1>
        <div class="gallery__tabs" role="tablist">
          {DEMO_SCREENS.map((s) => (
            <button type="button" role="tab" aria-selected={s === screen} class="gallery__tab" onClick={() => setScreen(s)}>
              {ui.demoLabels[s]}
            </button>
          ))}
        </div>
      </header>
      <div class="gallery__grid">
        {DESIGNS.map((d) => (
          <figure class="gallery__item">
            <iframe
              class="gallery__frame"
              title={`${designText(d).name}: ${ui.demoLabels[screen]}`}
              src={`${base}?design=${d.id}&demo=${screen}`}
              loading="lazy"
            />
            <figcaption class="gallery__caption">
              <strong>{designText(d).name}</strong>
              <span>{designText(d).description}</span>
              <a href={`${base}?design=${d.id}`} target="_blank" rel="noopener">
                {ui.open} ↗
              </a>
            </figcaption>
          </figure>
        ))}
      </div>
    </div>
  );
}
