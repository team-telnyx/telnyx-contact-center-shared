import { getFieldsForAction } from "../data-sources-schema.js";

// These unedited templates promise specific runtime inputs. A destination URL
// or a response variable alone does not implement the requested lookup.
const contracts = {
  database0: {
    type: "data_action",
    dataSource: "contacts",
    action: "list",
    queryParams: { email: "{{form_payload.email}}" },
  },
  database3: {
    type: "data_action",
    dataSource: "kb_articles",
    action: "list",
    queryParams: { q: "{{request_payload.subject}}" },
  },
  form3: {
    type: "http_request_action",
    method: "POST",
    bodyType: "params",
    bodyParams: {
      subject: "{{form_payload.subject}}",
      description: "{{form_payload.description}}",
    },
  },
  http2: {
    type: "http_request_action",
    method: "GET",
    queryParams: { case_id: "{{request_payload.case_id}}" },
  },
};
export function inputContract(id) {
  return Object.hasOwn(contracts, id) ? contracts[id] : null;
}

export function missingInputs(data, resolved = false) {
  const contract = inputContract(data.inputTemplate);
  const config = data.config || {};
  const missing = [];
  function empty(value) {
    const text = String(value ?? "").trim();
    return (
      !text ||
      /^(null|undefined)$/i.test(text) ||
      (resolved && text.includes("{{"))
    );
  }
  if (
    data.copilot &&
    data.nodeType === "data_action" &&
    config.action === "list"
  ) {
    const allowed = getFieldsForAction(config.dataSource, "list");
    const filters = Object.entries(config.queryParams || {}).filter(
      ([key]) => !["page", "pageSize"].includes(key),
    );
    // Losing even one of several AND filters can broaden the query.
    if (!filters.length && !contract) missing.push("queryParams");
    for (const [key, value] of filters)
      if (!Object.hasOwn(allowed, key) || empty(value))
        missing.push("queryParams." + key);
  }
  if (data.copilot && data.nodeType === "data_action") {
    if (
      ["read", "update"].includes(config.action) &&
      resolved &&
      empty(config.recordId)
    )
      missing.push("recordId");
    if (["create", "update"].includes(config.action)) {
      const entries = Object.entries(config.fields || {});
      if (resolved && !entries.length) missing.push("fields");
      for (const [key, value] of entries) {
        if (empty(value)) missing.push("fields." + key);
      }
      if (data.inputTemplate === "form0") {
        for (const key of ["first_name", "email_address_1"]) {
          if (empty(config.fields?.[key])) missing.push("fields." + key);
        }
      }
    }
  }
  if (data.copilot && data.nodeType === "http_request_action" && resolved) {
    if (empty(config.url)) missing.push("url");
    for (const group of ["bodyParams", "queryParams", "pathParams"])
      for (const [key, value] of Object.entries(config[group] || {}))
        if (empty(value)) missing.push(group + "." + key);
  }
  if (!contract || data.nodeType !== contract.type)
    return [...new Set(missing)];
  for (const [key, expected] of Object.entries(contract)) {
    if (key === "type") continue;
    if (typeof expected === "string") {
      if (config[key] !== expected) missing.push(key);
    } else {
      for (const field of Object.keys(expected)) {
        if (empty(config[key]?.[field])) missing.push(key + "." + field);
      }
    }
  }
  return [...new Set(missing)];
}

export function parameterMap(value, root) {
  if (
    !value ||
    typeof value !== "object" ||
    Array.isArray(value) ||
    Object.keys(value).length > 50
  )
    throw Error("Use an object of input parameter mappings");
  const entries = Object.entries(value);
  for (const [name, ref] of entries) {
    if (
      !/^[a-z][\w-]{0,60}$/i.test(name) ||
      /^(constructor|prototype|authorization|cookie|password|token|api[_-]?key|secret)$/i.test(
        name,
      ) ||
      typeof ref !== "string" ||
      !/^\{\{(?:request|form)_payload(?:\.[a-zA-Z][\w-]{0,60}){1,6}\}\}$/.test(
        ref,
      ) ||
      !ref.startsWith("{{" + root + ".") ||
      /\.(constructor|prototype|authorization|cookie|password|token|api[_-]?key|secret)(?:\.|\})/i.test(
        ref,
      )
    )
      throw Error(
        "Use only named inputs from " + root + " for request parameters",
      );
  }
  return Object.fromEntries(entries);
}
