"use client";

import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import StationArtwork from "@/components/telephony/StationArtwork";
import { VENDOR_MODELS } from "@/lib/hardphones/model-catalog.mjs";

export default function PhoneModelSelect({ vendor, value, onValueChange, placeholder, label, id }) {
  return (
    <Select value={value || ""} onValueChange={onValueChange}>
      <SelectTrigger id={id} aria-label={label} className="mt-1 w-full">
        <SelectValue placeholder={placeholder} />
      </SelectTrigger>
      <SelectContent>
        {(VENDOR_MODELS[vendor] || []).map((model) => (
          <SelectItem key={model} value={model} textValue={model}>
            <span className="flex items-center gap-2">
              <span aria-hidden="true" className="shrink-0">
                <StationArtwork station={{ vendor, model, kind: "deskphone" }} className="size-8" />
              </span>
              <span>{model}</span>
            </span>
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}
