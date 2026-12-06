import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { parse } from "@formatjs/icu-messageformat-parser";
import { formPromptGroups } from "../components/forms/form-copilot-prompts.mjs";
import { messageId, UI_LOCALES } from "../lib/i18n/locales.mjs";

for (const locale of UI_LOCALES) {
  test(`Forms offers five localized groups of five editable requests in ${locale.id}`, () => {
    const messages = JSON.parse(readFileSync(`messages/${locale.id}.json`, "utf8")).ui;
    const translate = source => {
      const value = messages[messageId(source)];
      assert(value?.trim(), source);
      return parse(value).map(node => node.value).join("");
    };
    const blank = formPromptGroups(translate, false);
    const existing = formPromptGroups(translate, true);
    assert.deepEqual(blank.map(group => group.id), ["single", "multi", "fields", "layouts", "agents"]);
    assert.equal(new Set(blank.map(group => group.label)).size, 5);
    const all = blank.flatMap(group => group.prompts);
    assert.equal(new Set(all.map(item => item.id)).size, 25);
    assert.equal(new Set(all.map(item => item.prompt)).size, 25);
    assert.match(all.find(item => item.id === "caller").prompt, /caller\.from_number/);
    for (const [index, group] of blank.entries()) {
      assert.equal(group.prompts.length, 5);
      assert.equal(new Set(group.prompts.map(item => item.title)).size, 5);
      for (const [i, item] of group.prompts.entries()) {
        const chosen = existing[index].prompts[i];
        assert.equal(chosen.id, item.id);
        assert(chosen.prompt.endsWith(item.prompt));
        assert(chosen.prompt.length > item.prompt.length && chosen.prompt.length < 12000);
      }
    }
    assert.notEqual(existing[0].prompts[0].prompt.split(blank[0].prompts[0].prompt)[0],
      existing[2].prompts[0].prompt.split(blank[2].prompts[0].prompt)[0]);
  });
}
