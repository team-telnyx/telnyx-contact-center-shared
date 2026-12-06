'use client';

import { memo } from 'react';
import { CodeBlock, CodeBlockCopyButton } from '@/components/ai-elements/code-block';
import { useUiText } from '@/components/i18n/use-ui-text';

// Chat supplies the surrounding caption. The payload itself uses the session webhook viewer.
export const ChatCodeBlock = memo(function ChatCodeBlock({
  code,
  language = 'text',
  label,
  incomplete = false,
  startLine = 1,
  lineNumbers = false,
}) {
  const tUi = useUiText();
  return (
    <figure data-slot="code-block" data-language={language} className="m-0 w-full min-w-0 space-y-1">
      <figcaption className="text-xs font-medium text-muted-foreground">{label || language}</figcaption>
      <CodeBlock code={code} language={language} showLineNumbers={lineNumbers} startingLineNumber={startLine}>
        <CodeBlockCopyButton type="button" disabled={incomplete} aria-label={tUi('Copy')} title={tUi('Copy')} />
      </CodeBlock>
    </figure>
  );
});
