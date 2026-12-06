import { inputContract, missingInputs } from "./app-inputs.mjs";
// Hints for an unmodified example. Free-form requests use the ordinary catalog.
// The model still chooses topology, parameters, bindings and wording.
const examples = {
  call: {
    phone0: "incoming_call answer speak enqueue",
    phone1: "incoming_call answer schedules enqueue speak hangup",
    phone2: "incoming_call answer play_audio enqueue",
    phone3: "incoming_call answer speak hangup",
    phone4: "incoming_call answer gather_speak switch enqueue",
    menu0: "incoming_call answer gather_speak switch enqueue",
    menu4: "incoming_call answer gather_speak",
  },
  app: {
    form0: "form_submit data_action form_submit_status",
    form1: "form_submit data_action form_submit_status",
    form2: "form_submit condition form_submit_status",
    form3: "form_submit http_request_action form_submit_status",
    form4: "form_submit start_process form_submit_status",
    http0: "http_request condition data_action flow_end",
    http1: "http_request switch flow_end",
    http2: "http_request http_request_action flow_end",
    http3: "http_request mcp_tool flow_end",
    http4: "http_request return_process_result flow_end",
    database0: "form_submit data_action form_submit_status",
    database1: "form_submit condition data_action form_submit_status",
    database3: "http_request data_action flow_end",
    branch0: "http_request condition set_variable flow_end",
    branch3: "http_request schedules set_variable flow_end",
    branch4: "form_submit condition start_process form_submit_status",
  },
  process: {
    case0:
      "process_start process_form process_branch process_status process_end",
    case1: "process_start process_form process_branch process_end",
    case2: "process_start process_form process_branch process_end",
    case3: "process_start process_form process_end",
    case4: "process_start process_branch process_form process_end",
    link0: "process_start process_child process_form process_end",
    link1: "process_start process_request process_wait process_end",
    link2: "process_start process_mcp process_form process_end",
    link3: "process_start process_inference process_form process_end",
    link4: "process_start ai_decision process_form process_end",
  },
};

export function templateGoal({
  kind,
  templateId,
  nodes,
  selectedId,
  edges = [],
  prompt = "",
}) {
  if (!templateId) {
    if (
      kind === "call" &&
      !nodes.length &&
      !/\b(?:nie|without|never|not|don't|explain|review|why|czy|wyjaśnij)\b|\?/i.test(
        prompt,
      ) &&
      /(?:przekieruj|skieruj|przekaż|połącz|przełącz).{0,80}do kolejki|(?:route|transfer|send|forward).{0,80}to (?:[\w-]+ ){0,3}queue\b/i.test(
        prompt,
      )
    )
      return {
        required: ["enqueue"],
        hint: "Include enqueue even when no queue is named. Leave queue_name empty if unspecified.",
      };
    return {};
  }
  if (
    /^check[0-4]$/.test(templateId) ||
    ["database2", "database4", "time4"].includes(templateId)
  )
    return {
      readOnly: true,
      hint: "Review only. Answer in message. Omit all edits.",
    };
  const selected = nodes.find((n) => n.id === selectedId);
  const alias = (id) => "n" + (1 + nodes.findIndex((n) => n.id === id));
  const port = (e) =>
    Number(String(e.sourceHandle ?? "0").replace(/^output-/, ""));
  const disconnect = (e) =>
    "Use disconnect:" +
    JSON.stringify([[alias(e.source), port(e), alias(e.target)]]) +
    ". ";
  if (
    ["menu1", "menu2", "menu3"].includes(templateId) &&
    selected?.data.nodeType === "gather_speak"
  ) {
    const next = edges.find((e) => e.source === selectedId && port(e) === 1);
    const menu = nodes.find(
      (n) => n.id === next?.target && n.data.nodeType === "switch",
    );
    if (menu?.data.config?.cases?.length) {
      const fallback = edges.find(
        (e) =>
          e.source === menu.id && port(e) === menu.data.config.cases.length,
      );
      if (templateId !== "menu3" && fallback) {
        const leaf = nodes.find((n) => n.id === fallback.target);
        const oldEnd =
          leaf?.data.nodeType === "hangup" &&
          edges.filter((e) => e.target === leaf.id).length === 1;
        return {
          added: ["gather_speak", "switch", "enqueue"],
          hint:
            "Replace only the default path. " +
            disconnect(fallback) +
            "Insert a second gather_speak (output 1) and switch with the same cases and destinations for valid keys. Its default goes to a new enqueue. Do not connect enqueue to hangup. " +
            (oldEnd
              ? "This replaces a single-use hangup. Include remove:" +
                JSON.stringify([alias(leaf.id)]) +
                " so it is not orphaned."
              : "Keep all other reachable nodes."),
        };
      }
      if (templateId === "menu3")
        return {
          added: ["gather_speak", "switch"],
          hint: "Insert gather_speak and switch on Help (Pomoc) only. Disconnect its original inbound edge first. Route the new default to the existing Help queue, and add two separate enqueue actions with blank queues. Do not ask for queue names before generating.",
        };
    }
  }
  if (templateId === "pencil2" && selected?.data.nodeType === "speak")
    return {
      added: ["play_audio"],
      hint:
        "Remove " +
        alias(selectedId) +
        " and replace with new play_audio, config empty. Reconnect input and output 1. Ask for file in message alongside these changes.",
    };
  if (
    ["task0", "task3"].includes(templateId) &&
    selected?.data.nodeType === "process_form"
  ) {
    const link = edges.find((e) => e.source === selectedId && port(e) === 0);
    if (link)
      return {
        added: [templateId === "task0" ? "process_form" : "process_branch"],
        hint:
          "Apply changes now. " +
          disconnect(link) +
          (templateId === "task0"
            ? "Insert a new process_form with blank bindings in this gap. Ask for queue in message alongside edits."
            : "Insert process_branch here. Reuse the existing target for approval and add a new process_end for the other outcome."),
      };
  }
  const targeted = {
    task0:
      "Add a process_form step before process_end by disconnecting that edge and inserting the new node. Ask for bindings only in message.",
    task3:
      "Insert a process_branch between the human form and its current end. Disconnect the original edge first. Route each outcome to a separate process_end.",
    pencil2:
      "Replace the selected speak with a play_audio node. Leave audio_url unconfigured until a file is chosen. Preserve incoming connection and output 1.",
    menu1:
      "Repeat the menu once with a second gather node. Do not use counter expressions or loops.",
    menu2:
      "Duplicate the menu once for a second try. Do not use counter expressions or loops.",
    time3:
      "Insert process_wait after the selected human task. Disconnect its existing link first, then reconnect both successful and timeout outcomes. Set timeoutHours 24. Add process_form on timeout.",
    menu3:
      "Insert a submenu before the Help queue. Use disconnect to free the specific input path. Preserve other branches.",
    time2:
      "Patch the selected process_form sla.warningPercent, preserve sla.hours. Never add a wait node.",
    task1:
      "Patch the existing selected process_form. Leave skills for the administrator to select. Never invent an ID.",
    queue4:
      "Insert a new speak immediately before enqueue. Do not overwrite existing announcements.",
    queue2:
      "Update only the queue_name on the one matching enqueue if unambiguous.",
    pencil4: "Return layout:true without changing any nodes or edges.",
  };
  if (nodes.length && Object.hasOwn(targeted, templateId))
    return { hint: targeted[templateId] };
  const types = examples[kind]?.[templateId];
  if (nodes.length || typeof types !== "string") return {};
  const required = types.split(" ");
  const preset = inputContract(templateId);
  return {
    required,
    hint:
      "Create a graph now. Required node types (repeat where needed): " +
      types +
      ". No clarification-only response. Keep missing bindings empty. Use an appropriate action for every outcome." +
      (preset
        ? " Use this action with these exact parameter mappings: " +
          JSON.stringify(preset)
        : ""),
  };
}

export function checkTemplateGoal(context, result) {
  const { required, readOnly, added } = templateGoal(context);
  for (const type of added || []) {
    if (
      !result.nodes?.some(
        (n) =>
          n.data.nodeType === type &&
          !context.nodes.some((old) => old.id === n.id),
      )
    )
      throw Error(
        "Include the requested new " +
          added.join(", ") +
          " in the graph. Leave missing bindings empty.",
      );
  }
  if (readOnly && result.nodes)
    throw Error("Review only. Do not change the graph.");
  if (
    context.templateId === "time2" &&
    result.nodes &&
    result.nodes.some((n) => !context.nodes.some((old) => n.id === old.id))
  )
    throw Error("Patch the existing task SLA only");
  if (
    context.templateId === "time3" &&
    context.nodes.some(
      (n) => n.id === context.selectedId && n.data.nodeType === "process_form",
    ) &&
    !result.nodes?.some(
      (n) =>
        n.data.nodeType === "process_wait" &&
        Number(n.data.config.timeoutHours) === 24,
    )
  )
    throw Error(
      "Insert a process_wait with timeoutHours 24. Disconnect the old task-to-end edge first.",
    );
  if (!required) return;
  const nodes = result.nodes || [];
  const ofType = (t) => nodes.filter((n) => n.data.nodeType === t);
  const id = context.templateId;
  const preset = inputContract(id);
  if (preset) {
    const actions = ofType(preset.type);
    if (
      actions.length !== 1 ||
      actions[0].data.inputTemplate !== id ||
      missingInputs(actions[0].data).length
    )
      throw Error("Use one action with all requested input mappings");
  }
  for (const type of required)
    if (
      !ofType(type).length &&
      !(id === "menu4" && type === "gather_speak" && ofType("gather").length)
    )
      throw Error("Create the entire diagram including " + required.join(", "));
  if (
    id === "phone0" &&
    !ofType("enqueue").some((n) => n.data.config.queue_name === "XYZ") &&
    context.queues?.some((q) => q.name === "XYZ")
  )
    throw Error("Use queue_name XYZ");
  if (id === "form0" || id === "form1") {
    const action = ofType("data_action")[0].data.config;
    if (
      action.action !== "create" ||
      action.dataSource !== (id === "form0" ? "contacts" : "tasks")
    )
      throw Error(
        "Use data_action create for " + (id === "form0" ? "contacts" : "tasks"),
      );
    if (
      id === "form0" &&
      (!action.fields?.email_address_1 || !action.fields.first_name)
    )
      throw Error(
        "Map first_name and email_address_1 from form_payload.first_name and form_payload.email",
      );
    for (const status of ["success", "error"])
      if (
        !ofType("form_submit_status").some(
          (n) => n.data.config.status === status,
        )
      )
        throw Error("Return both success and error statuses");
  }
  if (
    id === "case0" &&
    ofType("process_start")[0].data.config.sla?.hours !== 48
  )
    throw Error("Set process_start sla.hours to 48");
  if (["case2", "case3"].includes(id) && ofType("process_form").length < 2)
    throw Error("Include two separate human forms");
}
