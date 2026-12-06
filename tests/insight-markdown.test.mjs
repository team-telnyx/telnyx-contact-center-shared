import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeInsightMarkdown } from '../lib/ai/insight-markdown.mjs';

const document = '## Sentiment Analysis\n\n**Overall Sentiment:** Neutral\n\n1. **Start:** Calm\n2. **End:** Calm';
test('provider Markdown envelopes render as a document', () => {
  for (const fence of ['```markdown', '```md', '~~~markdown']) {
    assert.equal(normalizeInsightMarkdown(`${fence}\n${document}\n${fence.slice(0,3)}`), document);
  }
  assert.equal(normalizeInsightMarkdown(`\r\n\x60\x60\x60MARKDOWN\r\n${document}\r\n\x60\x60\x60\r\n`), document);
});
test('ordinary prose and structured or executable code keep their semantics', () => {
  for (const text of [document, 'Ordinary analysis', '```json\n{"score":5}\n```', '```javascript\nconst a=1;\n```', '```\nconst a=1;\n```', '```\n# calculate total\ntotal = 1\n```', '```\n**options**\n```', `\x60\x60\x60\n${document}\n\x60\x60\x60`]) {
    assert.equal(normalizeInsightMarkdown(text), text);
  }
});
test('sibling blocks and incomplete envelopes are preserved', () => {
  for (const text of ['```md\n# First\n```\n\n```js\nthrow Error();\n```', '```markdown\n# Incomplete', 'Intro\n```markdown\n# Example\n```']) {
    assert.equal(normalizeInsightMarkdown(text), text);
  }
});
test('a longer Markdown envelope preserves genuine inner code fences', () => {
  const body = '## Analysis\n\n```json\n{"score":5}\n```';
  assert.equal(normalizeInsightMarkdown('````markdown\n' + body + '\n````'), body);
});
test('semantic whitespace is preserved inside and outside Markdown envelopes', () => {
  for (const text of ['    total = 1\n    print(total)\n', '\n\tcode\n', 'First line  \r\nNext line\r\n', '    ```markdown\n# This is indented code\n    ```']) {
    assert.equal(normalizeInsightMarkdown(text), text);
  }
  const body = '    total = 1\n\nParagraph with a hard break  \nNext line  ';
  assert.equal(normalizeInsightMarkdown(`\n\x60\x60\x60markdown\n\n${body}\n\n\x60\x60\x60\n`), body);
});
