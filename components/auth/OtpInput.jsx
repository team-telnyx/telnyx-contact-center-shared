"use client";

import { useEffect, useRef } from "react";
import { Input } from "@/components/ui/input";
import { useUiText } from "@/components/i18n/use-ui-text";

const length = 6;

function digits(text) {
  return text.replace(/[٠-٩۰-۹]/g, (digit) => String(digit.charCodeAt(0) & 15)).replace(/\D/g, "");
}

export default function OtpInput({ value, onChange, disabled, invalid }) {
  const tUi = useUiText();
  const label = tUi("Six-digit code");
  const fields = useRef([]);
  useEffect(() => {
    if (!disabled) fields.current[0]?.focus();
  }, [disabled]);

  function focus(index) {
    const field = fields.current[Math.min(length - 1, Math.max(0, index))];
    field.focus();
    field.select();
  }

  function update(index, text) {
    const incoming = digits(text);
    if (text && !incoming) return;
    // Autofill can deliver the whole code to any cell. Preserve positions when editing one digit.
    const start = incoming.length >= length ? 0 : index;
    const cells = value.padEnd(length, " ").split("");
    cells.splice(start, incoming.length || 1, ...(incoming || " "));
    onChange(cells.slice(0, length).join("").trimEnd());
    focus(start + incoming.length);
  }

  return (
    <div
      role="group"
      aria-label={label}
      dir="ltr"
      className="mx-auto grid w-full max-w-[22rem] grid-cols-6 gap-2"
    >
      {Array.from({ length }, (_, index) => (
        <Input
          key={index}
          ref={(node) => {
            fields.current[index] = node;
          }}
          aria-label={`${label} ${index + 1}/${length}`}
          aria-invalid={invalid || undefined}
          className="aspect-square h-auto min-w-0 rounded-lg p-0 text-center text-xl font-semibold tabular-nums focus:border-telnyx-green focus:ring-2 focus:ring-telnyx-green/25 md:text-xl"
          inputMode="numeric"
          autoComplete={index === 0 ? "one-time-code" : "off"}
          pattern="[0-9]"
          required
          disabled={disabled}
          value={value[index]?.trim() || ""}
          onFocus={(event) => event.target.select()}
          onClick={(event) => event.target.select()}
          onChange={(event) => update(index, event.nativeEvent.data || event.target.value)}
          onPaste={(event) => {
            event.preventDefault();
            update(index, event.clipboardData.getData("text"));
          }}
          onKeyDown={(event) => {
            if (event.key === "Backspace" || event.key === "Delete") {
              event.preventDefault();
              const back = event.key === "Backspace" && !event.currentTarget.value && index > 0;
              update(back ? index - 1 : index, "");
            } else if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
              event.preventDefault();
              focus(index + (event.key === "ArrowLeft" ? -1 : 1));
            }
          }}
        />
      ))}
    </div>
  );
}
