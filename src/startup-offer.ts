import { Key, isKeyRelease, matchesKey, truncateToWidth, wrapTextWithAnsi } from "@earendil-works/pi-tui";

export const OFFER_TITLE = "Set up decision questions for this project?";
export const OFFER_PARAGRAPHS = [
  "Adds decision-question guidance to `AGENTS.md`.",
  "Models that follow guidance reliably may not need a retry. For models that miss questions, one retry offers another chance but uses an extra model response when triggered.",
];
export const OFFER_CHOICES = ["Yes", "Yes, with one retry", "No"];
export const OFFER_HINT = "Enter selects an option. Escape leaves the decision open and offers again next session.";

// One factory serves the live startup dialog and development previews.
export function createStartupOffer(tui: any, theme: any, keybindings: any, done: (choice: string | undefined) => void) {
  let index = 0;
  const matches = (data: string, action: string, fallback: string) =>
    typeof keybindings.matches === "function" ? keybindings.matches(data, action) : matchesKey(data, fallback);
  return {
    invalidate() {},
    render(width: number): string[] {
      const lines: string[] = [];
      const add = (text: string, color: string) => {
        for (const line of wrapTextWithAnsi(text, Math.max(1, width))) {
          lines.push(truncateToWidth(theme.fg(color, line), width));
        }
      };
      add(theme.bold(OFFER_TITLE), "accent");
      for (const paragraph of OFFER_PARAGRAPHS) {
        lines.push("");
        add(paragraph, "text");
      }
      lines.push("");
      OFFER_CHOICES.forEach((choice, row) => add(`${row === index ? "❯" : " "} ${choice}`, row === index ? "accent" : "text"));
      lines.push("");
      add(OFFER_HINT, "dim");
      return lines;
    },
    handleInput(data: string) {
      if (isKeyRelease(data)) return;
      if (matches(data, "tui.select.confirm", Key.enter)) done(OFFER_CHOICES[index]);
      else if (matches(data, "tui.select.cancel", Key.escape)) done(undefined);
      else if (matches(data, "tui.select.up", Key.up)) index = Math.max(0, index - 1);
      else if (matches(data, "tui.select.down", Key.down)) index = Math.min(OFFER_CHOICES.length - 1, index + 1);
      else return;
      tui.requestRender();
    },
  };
}

export function offerDecisionRule(ctx: any): Promise<string | undefined> {
  return ctx.ui.custom(createStartupOffer, { blocked: { kind: "question", message: OFFER_TITLE } });
}
