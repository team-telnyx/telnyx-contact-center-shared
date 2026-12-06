'use client';

// MessageResponse from Vercel AI Elements, using the application's shared class utility.
import { memo } from 'react';
import { Streamdown } from 'streamdown';
import { cjk } from '@streamdown/cjk';
import { code } from '@streamdown/code';
import { math } from '@streamdown/math';
import { mermaid } from '@streamdown/mermaid';
import { cn } from '@/lib/utils';
import 'streamdown/styles.css';
import 'katex/dist/katex.min.css';

const plugins = { cjk, code, math, mermaid };

export const MessageResponse = memo(function MessageResponse({ className, ...props }) {
  return (
    <Streamdown
      className={cn('size-full [&>*:first-child]:mt-0 [&>*:last-child]:mb-0', className)}
      plugins={plugins}
      {...props}
    />
  );
});
