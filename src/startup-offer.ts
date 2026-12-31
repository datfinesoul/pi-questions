import { Key, isKeyRelease, matchesKey, truncateToWidth, wrapTextWithAnsi } from "@earendil-works/pi-tui";

export const OFFER_TITLE = "Set up decision questions for this project?";
export const OFFER_PARAGRAPHS = [
  "Adds decision-question guidance to `AGENTS.md`.",
  "Models that follow guidance reliably may not need a retry. For models that miss questions, one retry offers another chance but uses an extra model response when triggered.",
];
export const OFFER_CHOICES = ["Yes", "Yes, with one retry", "No"];
export const OFFER_HINT = "Enter selects an option. Escape leaves the decision open and offers again next session.";

export const STORE_OFFER_TITLE = "Turn on the answer store for this project?";
export const STORE_OFFER_PARAGRAPHS = [
  "Records each question and answer in append-only logs under your user data directory. Project and user scopes stay separate.",
  "Adds the `/questions` browser and the read-only `question_history` tool. The store is not a security boundary. Do not enter secrets.",
];
export const STORE_OFFER_CHOICES = ["Yes", "No"];
export const STORE_OFFER_HINT = OFFER_HINT;

interface ChoiceOffer {
  title: string;
  paragraphs: string[];
  choices: string[];
  hint: string;
  initialIndex?: number;
}

// One factory serves the live startup dialogs and development previews.
function createChoiceOffer(tui: any, theme: any, keybindings: any, done: (choice: string | undefined) => void, offer: ChoiceOffer) {
  let index = Math.min(Math.max(offer.initialIndex ?? 0, 0), offer.choices.length - 1);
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
      add(theme.bold(offer.title), "accent");
      for (const paragraph of offer.paragraphs) {
        lines.push("");
        add(paragraph, "text");
      }
      lines.push("");
      offer.choices.forEach((choice, row) => add(`${row === index ? "❯" : " "} ${choice}`, row === index ? "accent" : "text"));
      lines.push("");
      add(offer.hint, "dim");
      return lines;
    },
    handleInput(data: string) {
      if (isKeyRelease(data)) return;
      if (matches(data, "tui.select.confirm", Key.enter)) done(offer.choices[index]);
      else if (matches(data, "tui.select.cancel", Key.escape)) done(undefined);
      else if (matches(data, "tui.select.up", Key.up)) index = Math.max(0, index - 1);
      else if (matches(data, "tui.select.down", Key.down)) index = Math.min(offer.choices.length - 1, index + 1);
      else return;
      tui.requestRender();
    },
  };
}

export function createStartupOffer(tui: any, theme: any, keybindings: any, done: (choice: string | undefined) => void) {
  return createChoiceOffer(tui, theme, keybindings, done, {
    title: OFFER_TITLE,
    paragraphs: OFFER_PARAGRAPHS,
    choices: OFFER_CHOICES,
    hint: OFFER_HINT,
  });
}

export function createAnswerStoreOffer(tui: any, theme: any, keybindings: any, done: (choice: string | undefined) => void) {
  return createChoiceOffer(tui, theme, keybindings, done, {
    title: STORE_OFFER_TITLE,
    paragraphs: STORE_OFFER_PARAGRAPHS,
    choices: STORE_OFFER_CHOICES,
    hint: STORE_OFFER_HINT,
    // The store is off by default, so No starts selected. Escape records
    // nothing and leaves the store off for the session.
    initialIndex: 1,
  });
}

export function offerDecisionRule(ctx: any): Promise<string | undefined> {
  return ctx.ui.custom(createStartupOffer, { blocked: { kind: "question", message: OFFER_TITLE } });
}

export function offerAnswerStore(ctx: any): Promise<string | undefined> {
  return ctx.ui.custom(createAnswerStoreOffer, { blocked: { kind: "question", message: STORE_OFFER_TITLE } });
}
