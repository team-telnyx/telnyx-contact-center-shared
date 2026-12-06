export function displayedTranslation(turn) {
  const clean = text => String(text || "").replace(/\s+/g, " ").trim();
  const translated = clean(turn.translation?.text);
  return translated.toLowerCase() !== clean(turn.transcript).toLowerCase() ? translated : "";
}

export function TranscriptTranslation({turn, isCustomer, children}) {
  const text = displayedTranslation(turn);
  if (!text) return null;
  return <div className={`max-w-[90%] rounded-xl px-3 py-2 mt-1 border border-border bg-muted/40 text-foreground ${isCustomer ? "rounded-tl-sm" : "rounded-tr-sm"}`}>
    <div className="flex items-center gap-2">
      <p lang={turn.translation.targetLanguage} className="text-sm leading-relaxed flex-1">{text}</p>
      {children}
    </div>
  </div>;
}
