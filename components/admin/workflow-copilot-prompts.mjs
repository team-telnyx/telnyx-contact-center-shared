export function workflowPromptGroups(tUi = (text) => text) {
  return [
    {
      id: "it",
      label: tUi("IT support"),
      prompts: [
        {
          id: "it0",
          title: tUi("VPN outage"),
          prompt: tUi(
            "Build an IT helpdesk script. Collect email and asset ID, look up the device via MCP. Determine VPN symptoms and scope. For a group outage recommend escalation to Networks L2. Confirm next steps.",
          ),
        },
        {
          id: "it1",
          title: tUi("Password reset"),
          prompt: tUi(
            "Prepare a safe password reset script. Identify the account, confirm verification according to company policy and check that access was restored. Never ask for a password or one-time code.",
          ),
        },
        {
          id: "it2",
          title: tUi("Access denied"),
          prompt: tUi(
            "Build a script for missing permissions. Capture the application, requested role and deadline. Ask about manager approval and summarize for the administrator.",
          ),
        },
        {
          id: "it3",
          title: tUi("Email outage"),
          prompt: tUi(
            "Diagnose email issues. Distinguish sending, receiving and sign-in, record the time and error. Confirm next steps.",
          ),
        },
        {
          id: "it4",
          title: tUi("Hardware replacement"),
          prompt: tUi(
            "Plan a laptop replacement call. Collect asset ID, fault description, location and preferred date. Confirm the details.",
          ),
        },
      ],
    },
    {
      id: "care",
      label: tUi("Customer care"),
      prompts: [
        {
          id: "care0",
          title: tUi("Complaint"),
          prompt: tUi(
            "Create a complaint script. Collect the order number, reason and expected resolution. Have the agent summarize and agree on a reply date.",
          ),
        },
        {
          id: "care1",
          title: tUi("Order status"),
          prompt: tUi(
            "Prepare an order status call. Collect the order number, propose a status lookup via MCP and handle no results.",
          ),
        },
        {
          id: "care2",
          title: tUi("Product return"),
          prompt: tUi(
            "Build a returns script. Collect order number, product, purchase date and reason. Confirm next steps.",
          ),
        },
        {
          id: "care3",
          title: tUi("Invoice dispute"),
          prompt: tUi(
            "Explain a charge. Collect invoice number, amount and billing period, record the objection and agree on a follow-up date.",
          ),
        },
        {
          id: "care4",
          title: tUi("Escalation"),
          prompt: tUi(
            "Plan a call with a dissatisfied customer. Require acknowledgement of the issue, desired outcome, next owner and callback.",
          ),
        },
      ],
    },
    {
      id: "sales",
      label: tUi("Sales"),
      prompts: [
        {
          id: "sales0",
          title: tUi("Lead qualification"),
          prompt: tUi(
            "Create a B2B lead qualification script. Capture need, budget, role and decision date. Agree on next steps.",
          ),
        },
        {
          id: "sales1",
          title: tUi("Product demo"),
          prompt: tUi(
            "Plan a product demo call. Determine customer goals, attendee count, scope, date and email address.",
          ),
        },
        {
          id: "sales2",
          title: tUi("Quote"),
          prompt: tUi(
            "Prepare a service quote call. Collect volume, markets and launch date, then confirm scope.",
          ),
        },
        {
          id: "sales3",
          title: tUi("Contract renewal"),
          prompt: tUi(
            "Build a renewal script. Ask about current usage, changing needs and renewal date. Summarize for the account manager.",
          ),
        },
        {
          id: "sales4",
          title: tUi("Cancellation"),
          prompt: tUi(
            "Plan a cancellation call. Establish the reason, end date and customer expectations. Require confirmation of the decision.",
          ),
        },
      ],
    },
    {
      id: "bookings",
      label: tUi("Bookings"),
      prompts: [
        {
          id: "bookings0",
          title: tUi("New appointment"),
          prompt: tUi(
            "Prepare an appointment script. Collect service, location, preferred date, time and phone. Read back the agreement.",
          ),
        },
        {
          id: "bookings1",
          title: tUi("Reschedule"),
          prompt: tUi(
            "Plan a rescheduling call. Separate the original and new dates, collect the booking number and ask for confirmation.",
          ),
        },
        {
          id: "bookings2",
          title: tUi("Cancel booking"),
          prompt: tUi(
            "Create a booking cancellation script. Verify the booking number and date, add an optional reason and require confirmation.",
          ),
        },
        {
          id: "bookings3",
          title: tUi("Waiting list"),
          prompt: tUi(
            "Create a waiting list call. Record the service, date range and consent to contact. Establish a preferred callback time.",
          ),
        },
        {
          id: "bookings4",
          title: tUi("Confirmation"),
          prompt: tUi(
            "Build a short appointment confirmation script. Record a yes or no answer and handle rescheduling requests.",
          ),
        },
      ],
    },
    {
      id: "edit",
      label: tUi("Editing"),
      prompts: [
        {
          id: "edit0",
          title: tUi("Add stage"),
          prompt: tUi(
            "Insert a summary stage before closing. The agent must read back details and obtain customer confirmation. Preserve the other stages.",
          ),
        },
        {
          id: "edit1",
          title: tUi("Add field"),
          prompt: tUi(
            "Add an optional callback phone number. Use Phone and collect the value from the customer.",
          ),
        },
        {
          id: "edit2",
          title: tUi("Improve validation"),
          prompt: tUi(
            "Check validation of required fields. Propose precise descriptions and reject incomplete identifiers. Preserve names used in integrations.",
          ),
        },
        {
          id: "edit3",
          title: tUi("Connect MCP"),
          prompt: tUi(
            "Propose an MCP lookup after collecting the identifier. Show the source argument and output field. Leave tool selection for review.",
          ),
        },
        {
          id: "edit4",
          title: tUi("Shorten call"),
          prompt: tUi(
            "Remove repeated questions and shorten agent instructions. Preserve required fields, their keys and dependency order.",
          ),
        },
      ],
    },
  ];
}
