"use client";

import { Response } from "@/components/ai-elements/response";
import { CodeBlock, CodeBlockCopyButton } from "@/components/ai-elements/code-block";
import { useUiText } from "@/components/i18n/use-ui-text";
import { normalizeInsightMarkdown } from "@/lib/ai/insight-markdown.mjs";
import { cn } from "@/lib/utils";

export default function InsightMarkdown({ children, compact = false, className }) {
  return (
    <Response className={cn("h-auto min-w-0 break-words", compact
      ? "text-xs [&_h1]:text-sm [&_h2]:text-sm [&_h3]:text-sm [&_h4]:text-sm"
      : "text-sm", className)}>
      {normalizeInsightMarkdown(children)}
    </Response>
  );
}

export function InsightResult({ value, compact, className }) {
  const tUi = useUiText();
  if (value !== null && typeof value === "object") {
    return (
      <CodeBlock code={JSON.stringify(value, null, 2)} language="json">
        <CodeBlockCopyButton aria-label={tUi("Copy")} />
      </CodeBlock>
    );
  }
  return <InsightMarkdown compact={compact} className={className}>{value}</InsightMarkdown>;
}
