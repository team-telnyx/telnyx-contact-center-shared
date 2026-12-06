// Keep the catalogue independent of React so live checks use the exact prompts shown in the editor.
export function formPromptGroups(tUi, hasContent) {
  const complete = (id, title, text) => ({
    id, title, prompt: hasContent
      ? `${tUi("Keep all existing pages and fields unchanged. Append the following as new pages at the end.")} ${text}`
      : text,
  });
  const add = (id, title, text) => ({
    id, title, prompt: hasContent
      ? `${tUi("Keep all existing fields and work on the current page.")} ${text}`
      : text,
  });

  return [
    {
      id: "single", label: tUi("One-page forms"),
      prompts: [
        complete("contact", tUi("Contact request"),
          tUi("Create a one-page contact form with required Name and Email text fields and an optional Message text area.")),
        complete("callback", tUi("Callback request"),
          tUi("Create a one-page callback form with a required phone number, a required date and time picker and an optional notes area.")),
        complete("survey", tUi("Post-call survey"),
          tUi("Build a one-page survey with a satisfaction slider from 1 to 5 in steps of 1, a Yes or No radio group for issue resolution and an optional comment area.")),
        complete("booking", tUi("Service appointment"),
          tUi("Build a one-page booking form with a required service dropdown offering Repair, Installation and Inspection, a required date-only picker and a required phone number.")),
        complete("lead", tUi("Sales lead"),
          tUi("Create a one-page sales lead form with a company text field, a required work email, a product dropdown offering Basic, Pro and Enterprise and a switch for requesting a demo.")),
      ],
    },
    {
      id: "multi", label: tUi("Multi-page forms"),
      prompts: [
        complete("support", tUi("Support ticket"),
          tUi("Build a two-page support form. On Contact, put required Name and Phone fields side by side in two columns. On Issue, add a priority dropdown with Low, Medium and High and a required description area.")),
        complete("return", tUi("Product return"),
          tUi("Build a two-page return form. On Order, require an order number and a product name. On Return, add a reason dropdown with Damaged, Wrong item and Other, then radio buttons for Refund or Exchange.")),
        complete("quote", tUi("Quote request"),
          tUi("Create a two-page quote form. On Project, add a required project description area and a target date picker without time. On Contact, add a required email and an optional phone number.")),
        complete("onboarding", tUi("Customer onboarding"),
          tUi("Build three pages. On Profile, require first and last name in separate fields. On Preferences, add radio buttons for Phone or Email and a newsletter switch. On Review, add a required confirmation checkbox and an optional notes area.")),
        complete("delivery", tUi("Delivery scheduling"),
          tUi("Create three pages. On Recipient, require a name and phone number. On Address, add street, city and postal code text fields. On Delivery, add a date-only picker and a dropdown for Morning or Afternoon.")),
      ],
    },
    {
      id: "fields", label: tUi("Individual fields"),
      prompts: [
        add("priority", tUi("Priority dropdown"),
          tUi("Add a required priority dropdown with Low, Medium, High and Urgent in that order.")),
        add("channel", tUi("Contact channel buttons"),
          tUi("Add a horizontal radio group for preferred contact channel with Phone, Email and SMS.")),
        add("consent", tUi("Consent checkbox"),
          tUi("Add one required consent checkbox with the caption “I agree to be contacted” and no list of options.")),
        add("rating", tUi("Recommendation score"),
          tUi("Add a slider for likelihood to recommend, from 0 to 10 in steps of 1.")),
        add("date", tUi("Follow-up date and time"),
          tUi("Add a required follow-up date and time picker as one field.")),
      ],
    },
    {
      id: "layouts", label: tUi("Field layouts"),
      prompts: [
        add("name", tUi("Name in two columns"),
          tUi("Add a two-column block with a required first name on the left and a required last name on the right.")),
        add("address", tUi("Address in a 2 × 2 grid"),
          tUi("Add a grid with two rows and two columns. Put Street and City in the first row and Postal code and Country in the second, one text field per cell.")),
        add("card", tUi("Billing details card"),
          tUi("Add a card titled Billing details containing two text fields for company name and tax ID.")),
        add("section", tUi("Incident details section"),
          tUi("Add an Incident section containing a date-only picker and a required multiline incident description.")),
        add("emergency", tUi("Contact card with columns"),
          tUi("Add an Emergency contact card. Inside it, place a two-column block with a name text field on the left and a phone text field on the right.")),
      ],
    },
    {
      id: "agents", label: tUi("Agent tools"),
      prompts: [
        add("caller", tUi("Live caller number"),
          tUi("Display the caller number as a read-only context value from caller.from_number.")),
        add("checklist", tUi("Call opening checklist"),
          tUi("Add three separate checkboxes without option lists for greeting the caller, confirming the reason for calling and explaining the next steps.")),
        add("faq", tUi("Expandable agent tips"),
          tUi("Add an accordion with two items, Opening and Closing. Write a short sample greeting and a short farewell as their respective contents.")),
        add("wrapup", tUi("Call outcome and notes"),
          tUi("Add a required outcome dropdown with Resolved, Escalated and Pending, followed by a multiline internal notes field.")),
        add("handoff", tUi("Escalation handoff"),
          tUi("Add a team dropdown with Billing, Support and Sales, a required multiline reason for escalation and an urgent case switch.")),
      ],
    },
  ];
}
