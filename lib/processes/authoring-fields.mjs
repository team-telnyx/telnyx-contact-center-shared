import { parseSetting } from "./catalog.mjs";

function read(value, fallback) {
  try {
    return parseSetting(value, fallback);
  } catch {
    return fallback;
  }
}

export function schemaPaths(schema, prefix = "", paths = new Map()) {
  for (const [name, field] of Object.entries(
    read(schema, {})?.properties || {},
  )) {
    const path = prefix + name;
    paths.set(path, field);
    if (field?.properties) schemaPaths(field, path + ".", paths);
  }
  return paths;
}

export function caseFieldSchemas(nodes = [], forms = [], variables = []) {
  const paths = new Map(variables.map((v) => [v, {}]));
  for (const node of nodes) {
    const c = node?.data?.config || {};
    if (node?.data?.nodeType === "ai_decision") {
      const prefix = c.resultVariable || "ai_decision";
      paths.set(prefix + ".status", {type:"string",enum:["ok","fallback"]});
      paths.set(prefix + ".call_priority", {type:"integer",enum:[1,2,3,4,5]});
    }
    schemaPaths(c.inputSchema, "", paths);
    const form = forms.find((f) => f.id === c.formId);
    for (const [id, rule] of Object.entries(read(c.fields, {}) || {})) {
      if (!rule?.path) continue;
      const field = form?.schema?.fields?.find((f) => f.id === id);
      if (!field) {
        if (!paths.has(rule.path)) paths.set(rule.path, {});
        continue;
      }
      const choices = (Array.isArray(field.options) ? field.options : [])
        .map((o) =>
          typeof o === "object" && o !== null
            ? { value: o.value, label: o.label ?? o.value }
            : { value: o, label: o },
        )
        .filter((o) => o.value != null);
      const type =
        {
          number: "number",
          slider: "number",
          checkbox: "boolean",
          switch: "boolean",
        }[field.type] || "string";
      paths.set(rule.path, {
        ...paths.get(rule.path),
        type,
        ...(choices.length
          ? { enum: choices.map((o) => o.value), choices }
          : {}),
      });
    }
    for (const [map, schema] of [
      [c.outputMap, c.outputSchema],
      [c.progressMap, c.progressSchema],
    ]) {
      const fields = schemaPaths(schema);
      for (const [dest, source] of Object.entries(read(map, {}) || {}))
        paths.set(dest, fields.get(source) || paths.get(dest) || {});
    }
  }
  return paths;
}
