import type { DesignMeta } from "../index.ts";

export default {
  id: "zvyraznovac",
  name: "Zvýrazňovač",
  description: "Čierne na bielom ako opravený test: správne podčiarkne žltý zvýrazňovač, zlé prečiarkne pero.",
  en: {
    name: "Highlighter",
    description: "Black on white like a marked test: right answers get a yellow highlighter, wrong ones a pen stroke.",
  },
  themeColor: "#fbfbfa",
  themeColorDark: "#232323",
} satisfies DesignMeta;
