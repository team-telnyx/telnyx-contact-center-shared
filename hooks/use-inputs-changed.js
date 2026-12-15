import { useState } from "react";

// Reset a local draft during render, before children see stale state. Track the
// inputs that identify a new draft (e.g. record ID), not every server refresh.
// Only use the result to adjust state owned by the calling component.
export function useInputsChanged(inputs) {
  const [previous, remember] = useState(null);
  const changed = !previous || inputs.length !== previous.length ||
    inputs.some((value, index) => !Object.is(value, previous[index]));
  if (changed) remember(inputs);
  return changed;
}
