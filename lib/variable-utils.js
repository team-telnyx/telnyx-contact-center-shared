import { sourceText } from "./i18n/source-text.mjs";
/**
 * Variable Utility Functions
 * Helpers for variable naming, validation, and reference extraction
 */

export const DEFAULT_INCOMING_CALL_PAYLOAD_VARIABLE = "call_payload";
export const DEFAULT_HTTP_REQUEST_PAYLOAD_VARIABLE = "request_payload";
export const DEFAULT_FORM_SUBMIT_PAYLOAD_VARIABLE = "form_payload";


/**
 * Generate a unique variable name by auto-incrementing if there's a conflict
 * @param {string} baseName - The base variable name
 * @param {Array<string>} existingNames - Array of existing variable names
 * @returns {string} Unique variable name
 */
export function generateUniqueVariableName(baseName, existingNames = []) {
  if (!existingNames.includes(baseName)) {
    return baseName;
  }

  let counter = 1;
  let uniqueName = `${baseName}_${counter}`;

  while (existingNames.includes(uniqueName)) {
    counter++;
    uniqueName = `${baseName}_${counter}`;
  }

  return uniqueName;
}

/**
 * Validate variable name (must be valid JavaScript identifier)
 * @param {string} name - Variable name to validate
 * @returns {Object} { valid: boolean, error: string }
 */
export function validateVariableName(name, tUi = sourceText) {
  if (!name) {
    return { valid: false, error: tUi("Variable name is required") };
  }

  if (typeof name !== "string") {
    return { valid: false, error: tUi("Variable name must be a string") };
  }

  // Check if it starts with letter or underscore
  if (!/^[a-zA-Z_]/.test(name)) {
    return {
      valid: false,
      error: tUi("Variable name must start with a letter or underscore"),
    };
  }

  // Check if it contains only alphanumeric and underscore
  if (!/^[a-zA-Z0-9_]+$/.test(name)) {
    return {
      valid: false,
      error: tUi("Variable name can only contain letters, numbers, and underscores"),
    };
  }

  // Check for reserved JavaScript keywords
  const reservedWords = [
    "break",
    "case",
    "catch",
    "class",
    "const",
    "continue",
    "debugger",
    "default",
    "delete",
    "do",
    "else",
    "export",
    "extends",
    "finally",
    "for",
    "function",
    "if",
    "import",
    "in",
    "instanceof",
    "let",
    "new",
    "return",
    "super",
    "switch",
    "this",
    "throw",
    "try",
    "typeof",
    "var",
    "void",
    "while",
    "with",
    "yield",
  ];

  if (reservedWords.includes(name.toLowerCase())) {
    return {
      valid: false,
      error: tUi("'{value0}' is a reserved keyword and cannot be used as a variable name", { value0: name }),
    };
  }

  return { valid: true };
}

/**
 * Extract all variable references from a text string
 * @param {string} text - Text containing {{variable}} references
 * @returns {Array<string>} Array of variable names (without braces)
 */
export function extractVariableReferences(text) {
  if (!text || typeof text !== "string") {
    return [];
  }

  const regex = /\{\{([^}]+)\}\}/g;
  const matches = [];
  let match;

  while ((match = regex.exec(text)) !== null) {
    matches.push(match[1].trim());
  }

  return matches;
}

/**
 * Validate that all variable references exist in available variables
 * @param {string} text - Text containing {{variable}} references
 * @param {Array<string>} availableVars - Array of available variable names
 * @returns {Object} { valid: boolean, errors: Array<string> }
 */
export function validateVariableReferences(text, availableVars = []) {
  const references = extractVariableReferences(text);
  const errors = [];

  references.forEach((ref) => {
    // Extract the root variable name (before any dots)
    let rootVar = ref.split(".")[0];

    // Strip array index notation if present (e.g., "varName[0]" -> "varName")
    const arrayIndexMatch = rootVar.match(/^([^[]+)\[/);
    if (arrayIndexMatch) {
      rootVar = arrayIndexMatch[1];
    }

    // Check if it's a special prefix
    if (
      rootVar === "global" ||
      rootVar === "payload" ||
      rootVar === "response"
    ) {
      return; // These are valid prefixes
    }

    // Check if the variable exists
    if (!availableVars.includes(rootVar)) {
      errors.push(`Variable '${rootVar}' is not defined`);
    }
  });

  return {
    valid: errors.length === 0,
    errors,
  };
}

/**
 * Suggest a variable name from a source path
 * Converts "payload.call_control_id" → "call_control_id"
 * @param {string} sourcePath - The source path (e.g., "payload.call_control_id")
 * @returns {string} Suggested variable name
 */
export function suggestVariableName(sourcePath) {
  if (!sourcePath) {
    return "";
  }

  // Split by dots and take the last part
  const parts = sourcePath.split(".");
  const lastPart = parts[parts.length - 1];

  // Convert to snake_case if it's camelCase
  const snakeCase = lastPart.replace(/([A-Z])/g, "_$1").toLowerCase();

  // Remove any non-alphanumeric characters except underscore
  const cleaned = snakeCase.replace(/[^a-z0-9_]/g, "_");

  // Remove leading/trailing underscores
  const trimmed = cleaned.replace(/^_+|_+$/g, "");

  // If empty after cleaning, use a default
  return trimmed || "variable";
}

/**
 * Get the value from an object using dot notation path
 * @param {Object} obj - The object to extract from
 * @param {string} path - Dot notation path (e.g., "payload.call_control_id")
 * @returns {*} The value at the path, or undefined if not found
 */
function parseJsonLikeString(value) {
  if (typeof value !== "string") return value;
  const trimmed = value.trim();
  if (!trimmed || !["{", "["].includes(trimmed[0])) return value;
  try {
    return JSON.parse(trimmed);
  } catch {
    return value;
  }
}

export function getValueByPath(obj, path) {
  if (!obj || !path) {
    return undefined;
  }

  const parts = path.split(".");
  let current = parseJsonLikeString(obj);

  for (const [index, part] of parts.entries()) {
    if (current === null || current === undefined) {
      return undefined;
    }

    current = parseJsonLikeString(current);

    if (typeof current !== "object") {
      return undefined;
    }

    if (part.endsWith("[]")) {
      current = current[part.slice(0, -2)];

      if (!Array.isArray(current)) {
        return undefined;
      }

      if (index < parts.length - 1) {
        current = current[0];
      }
    } else {
      current = current[part];
    }
  }

  return parseJsonLikeString(current);
}

export function resolveVariablePath(variables = {}, rawPath = "") {
  const trimmedPath = String(rawPath || "").trim();
  if (!trimmedPath) return undefined;

  if (trimmedPath.startsWith("global.")) {
    return getValueByPath(variables.global || {}, trimmedPath.substring(7));
  }
  if (trimmedPath.startsWith("payload.")) {
    return getValueByPath(variables.payload || {}, trimmedPath.substring(8));
  }
  if (trimmedPath.startsWith("response.")) {
    return getValueByPath(variables.response || {}, trimmedPath.substring(9));
  }
  if (trimmedPath.startsWith("client_state.")) {
    return getValueByPath(variables.client_state || {}, trimmedPath.substring(13));
  }

  // Backward-compatible alias used by outbound campaign flows and templates.
  // Older flows/documentation often refer to contact data as contact_data, while
  // the engine also exposes the same row_data as contact_record.
  if (trimmedPath === "contact_data" && variables.contact_data === undefined) {
    return variables.contact_record;
  }
  if (
    trimmedPath.startsWith("contact_data.") &&
    variables.contact_data === undefined &&
    variables.contact_record !== undefined
  ) {
    return getValueByPath(variables.contact_record, trimmedPath.substring(13));
  }

  if (trimmedPath.includes(".")) {
    return getValueByPath(variables, trimmedPath);
  }

  return variables[trimmedPath];
}

function stringifyTemplateValue(value) {
  if (value === undefined || value === null) return undefined;
  if (typeof value === "string") return value;
  if (typeof value === "object") return JSON.stringify(value);
  return String(value);
}

export function replaceTemplateVariables(value, variables = {}) {
  if (typeof value !== "string") return value;
  return value.replace(/\{\{([^}]+)\}\}/g, (match, varPath) => {
    const resolved = resolveVariablePath(variables, varPath);
    const stringValue = stringifyTemplateValue(resolved);
    return stringValue === undefined ? match : stringValue;
  });
}

/**
 * Set a value in an object using dot notation path
 * @param {Object} obj - The object to modify
 * @param {string} path - Dot notation path
 * @param {*} value - The value to set
 * @returns {Object} The modified object
 */
// Path segments that would reach an object's prototype rather than its own
// properties. Paths here come from variable mappings that an operator edits, so
// a path of "__proto__.polluted" would otherwise write onto Object.prototype
// and affect every object in the process.
const UNSAFE_PATH_SEGMENTS = new Set(["__proto__", "prototype", "constructor"]);

export function setValueByPath(obj, path, value) {
  if (!obj || !path) {
    return obj;
  }

  const parts = path.split(".");
  if (parts.some((part) => UNSAFE_PATH_SEGMENTS.has(part))) {
    return obj;
  }
  let current = obj;

  for (let i = 0; i < parts.length - 1; i++) {
    const part = parts[i];

    if (!Object.hasOwn(current, part) || typeof current[part] !== "object" || current[part] === null) {
      current[part] = {};
    }

    current = current[part];
  }

  current[parts[parts.length - 1]] = value;
  return obj;
}

const DEFAULT_OUTBOUND_CONTACT_FIELD_PATHS = [
  "id",
  "first_name",
  "last_name",
  "name",
  "email",
  "phone_number",
  "phone",
  "company",
  "title",
  "custom_data",
];

function addVariableName(names, name) {
  if (name && name.trim()) {
    names.push(name.trim());
  }
}

function addOutboundContactVariableNames(names, payloadVariable) {
  addVariableName(names, payloadVariable);
  addVariableName(names, "contact_data");
  addVariableName(names, "contact_record");

  const aliases = new Set([payloadVariable, "contact_data", "contact_record"]);
  aliases.forEach((alias) => {
    if (!alias) return;
    DEFAULT_OUTBOUND_CONTACT_FIELD_PATHS.forEach((field) => {
      addVariableName(names, `${alias}.${field}`);
    });
  });
}

/**
 * Get all variable names from nodes, edges, and global variables
 * @param {Object} flow - The flow definition
 * @returns {Array<string>} Array of all variable names
 */
export function getAllVariableNames(flow) {
  const names = [];

  // Get global variable names
  if (flow.globalVariables) {
    names.push(...Object.keys(flow.globalVariables));
  }

  // Get edge variable mapping names
  if (flow.edges) {
    flow.edges.forEach((edge) => {
      if (edge.data?.variableMappings) {
        edge.data.variableMappings.forEach((mapping) => {
          if (mapping.variableName) {
            names.push(mapping.variableName);
          }
        });
      }
    });
  }

  // Get variable names from Set Variable nodes
  if (flow.nodes) {
    flow.nodes.forEach((node) => {
      const nodeType = node.data?.nodeType;

      if (nodeType === "ai_decision") {
        const name = node.data?.config?.resultVariable || "ai_decision";
        names.push(name, ...["queue_id", "queue_name", "call_priority", "required_skills", "status", "reason"].map(field => `${name}.${field}`));
      }
      if (nodeType === "schedules") names.push(node.data?.config?.resultVariable || "schedule_result");

      // Set Variable nodes define variables directly
      if (nodeType === "set_variable") {
        const variableName = node.data?.config?.variableName;
        if (variableName && variableName.trim()) {
          names.push(variableName.trim());
        }
      }

      // HTTP Request nodes also create response variables
      if (nodeType === "http_request_action") {
        const responseVariable = node.data?.config?.responseVariable;
        if (responseVariable && responseVariable.trim()) {
          names.push(responseVariable.trim());
        }
      }

      // Incoming Call initiators expose the full Telnyx webhook payload as an alias.
      if (nodeType === "incoming_call") {
        const payloadVariable =
          node.data?.config?.payloadVariable ||
          node.data?.config?.payloadVariableName ||
          DEFAULT_INCOMING_CALL_PAYLOAD_VARIABLE;
        if (payloadVariable && payloadVariable.trim()) {
          names.push(payloadVariable.trim());
        }
      }

      // HTTP Request initiators expose the full request payload as an alias.
      if (nodeType === "http_request") {
        const payloadVariable =
          node.data?.config?.payloadVariable ||
          node.data?.config?.payloadVariableName ||
          DEFAULT_HTTP_REQUEST_PAYLOAD_VARIABLE;
        if (payloadVariable && payloadVariable.trim()) {
          names.push(payloadVariable.trim());
        }
      }

      // Form Submit initiators create a full submitted form payload variable
      if (nodeType === "form_submit") {
        const payloadVariable =
          node.data?.config?.payloadVariable ||
          node.data?.config?.payloadVariableName ||
          DEFAULT_FORM_SUBMIT_PAYLOAD_VARIABLE;
        if (payloadVariable && payloadVariable.trim()) {
          names.push(payloadVariable.trim());
        }
      }

      // Outbound Campaign initiator creates full contact record payload variable
      if (nodeType === "outbound_campaign") {
        const payloadVariable = node.data?.config?.payloadVariable || "contact_record";
        addOutboundContactVariableNames(names, payloadVariable);
      }

      // Data Action nodes also create response variables
      if (nodeType === "data_action") {
        const responseVariable = node.data?.config?.responseVariable;
        if (responseVariable && responseVariable.trim()) {
          names.push(responseVariable.trim());
        }
      }

      // MCP Tool nodes also create response variables
      if (nodeType === "mcp_tool") {
        const responseVariable = node.data?.config?.responseVariable || "mcp_response";
        if (responseVariable && responseVariable.trim()) {
          names.push(responseVariable.trim());
        }
      }
    });
  }

  return [...new Set(names)];
}

/**
 * Check if a variable name is a duplicate across the flow
 * @param {string} variableName - The variable name to check
 * @param {Object} flow - The flow definition { nodes, edges, globalVariables }
 * @param {Object} exclude - Optional exclusion criteria { type, id, edgeId, oldName }
 * @returns {Object} { isDuplicate: boolean, source: string, message: string }
 */
export function checkDuplicateVariableName(variableName, flow, exclude = {}, tUi = sourceText) {
  if (!variableName || !variableName.trim()) {
    return { isDuplicate: false, source: null, message: null };
  }

  const trimmedName = variableName.trim();

  // Check global variables
  if (flow.globalVariables && flow.globalVariables[trimmedName]) {
    // Exclude if we're editing this specific global variable
    if (exclude.type === "global" && exclude.oldName === trimmedName) {
      return { isDuplicate: false, source: null, message: null };
    }
    return {
      isDuplicate: true,
      source: "global",
      message: tUi("A global variable with this name already exists"),
    };
  }

  // Check edge variable mappings
  if (flow.edges) {
    for (const edge of flow.edges) {
      if (edge.data?.variableMappings) {
        for (const mapping of edge.data.variableMappings) {
          if (mapping.variableName === trimmedName) {
            // Exclude if we're editing this specific edge mapping
            if (exclude.type === "edge" && exclude.edgeId === edge.id) {
              continue;
            }
            return {
              isDuplicate: true,
              source: "edge",
              message: tUi("A variable with this name is defined on another edge"),
            };
          }
        }
      }
    }
  }

  // Check Set Variable nodes
  if (flow.nodes) {
    for (const node of flow.nodes) {
      const nodeType = node.data?.nodeType;

      if (nodeType === "set_variable") {
        const nodeVarName = node.data?.config?.variableName;
        if (nodeVarName && nodeVarName.trim() === trimmedName) {
          // Exclude if we're editing this specific node
          if (exclude.type === "set_variable" && exclude.id === node.id) {
            continue;
          }
          return {
            isDuplicate: true,
            source: "set_variable",
            message: tUi("A Set Variable node \"{value0}\" already defines this variable", { value0: node.data?.label || node.id }),
          };
        }
      }

      if (nodeType === "http_request_action") {
        const responseVar = node.data?.config?.responseVariable;
        if (responseVar && responseVar.trim() === trimmedName) {
          // Exclude if we're editing this specific node
          if (exclude.type === "http_request" && exclude.id === node.id) {
            continue;
          }
          return {
            isDuplicate: true,
            source: "http_request",
            message: tUi("An HTTP Request node \"{value0}\" already uses this response variable name", { value0: node.data?.label || node.id }),
          };
        }
      }

      if (nodeType === "incoming_call") {
        const payloadVar =
          node.data?.config?.payloadVariable ||
          node.data?.config?.payloadVariableName ||
          DEFAULT_INCOMING_CALL_PAYLOAD_VARIABLE;
        if (payloadVar && payloadVar.trim() === trimmedName) {
          if (exclude.type === "incoming_call" && exclude.id === node.id) {
            continue;
          }
          return {
            isDuplicate: true,
            source: "incoming_call",
            message: tUi("An Incoming Call node \"{value0}\" already uses this payload variable name", { value0: node.data?.label || node.id }),
          };
        }
      }

      if (nodeType === "http_request") {
        const payloadVar =
          node.data?.config?.payloadVariable ||
          node.data?.config?.payloadVariableName ||
          DEFAULT_HTTP_REQUEST_PAYLOAD_VARIABLE;
        if (payloadVar && payloadVar.trim() === trimmedName) {
          if (exclude.type === "http_request" && exclude.id === node.id) {
            continue;
          }
          return {
            isDuplicate: true,
            source: "http_request",
            message: tUi("An HTTP Request node \"{value0}\" already uses this payload variable name", { value0: node.data?.label || node.id }),
          };
        }
      }

      if (nodeType === "form_submit") {
        const payloadVar =
          node.data?.config?.payloadVariable ||
          node.data?.config?.payloadVariableName ||
          DEFAULT_FORM_SUBMIT_PAYLOAD_VARIABLE;
        if (payloadVar && payloadVar.trim() === trimmedName) {
          // Exclude if we're editing this specific node
          if (exclude.type === "form_submit" && exclude.id === node.id) {
            continue;
          }
          return {
            isDuplicate: true,
            source: "form_submit",
            message: tUi("A Form Submit node \"{value0}\" already uses this payload variable name", { value0: node.data?.label || node.id }),
          };
        }
      }

      if (nodeType === "outbound_campaign") {
        const payloadVar = node.data?.config?.payloadVariable || "contact_record";
        if (payloadVar && payloadVar.trim() === trimmedName) {
          if (exclude.type === "outbound_campaign" && exclude.id === node.id) {
            continue;
          }
          return {
            isDuplicate: true,
            source: "outbound_campaign",
            message: tUi("An Outbound Campaign node \"{value0}\" already uses this payload variable name", { value0: node.data?.label || node.id }),
          };
        }
      }

      if (nodeType === "data_action") {
        const responseVar = node.data?.config?.responseVariable;
        if (responseVar && responseVar.trim() === trimmedName) {
          // Exclude if we're editing this specific node
          if (exclude.type === "data_action" && exclude.id === node.id) {
            continue;
          }
          return {
            isDuplicate: true,
            source: "data_action",
            message: tUi("A Data Action node \"{value0}\" already uses this response variable name", { value0: node.data?.label || node.id }),
          };
        }
      }

      if (nodeType === "mcp_tool") {
        const responseVar = node.data?.config?.responseVariable || "mcp_response";
        if (responseVar && responseVar.trim() === trimmedName) {
          if (exclude.type === "mcp_tool" && exclude.id === node.id) {
            continue;
          }
          return {
            isDuplicate: true,
            source: "mcp_tool",
            message: tUi("An MCP Tool node \"{value0}\" already uses this response variable name", { value0: node.data?.label || node.id }),
          };
        }
      }
    }
  }

  return { isDuplicate: false, source: null, message: null };
}
