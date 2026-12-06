export function flowPromptGroups(kind, tUi = text => text) {
  switch (kind) {
    case "call": return [
      { id: "phone", label: tUi("Hotline"), prompts: [
        { id: "phone0", title: tUi("Greeting and queue"), prompt: tUi("Answer the incoming call. Say “Welcome to the service department.” When the greeting ends, route the caller to the XYZ queue.") },
        { id: "phone1", title: tUi("Business hours"), prompt: tUi("Answer the call and check the Office schedule. During business hours route to the Service queue; outside them, read out the opening hours and disconnect.") },
        { id: "phone2", title: tUi("Library recording"), prompt: tUi("After answering the call, play the “Welcome PL” recording. Wait for the recording to end and route to the Help queue.") },
        { id: "phone3", title: tUi("Break announcement"), prompt: tUi("Answer the call, read out the notice about the technical break until 14:00, and end the call after the announcement.") },
        { id: "phone4", title: tUi("Two languages"), prompt: tUi("After answering, ask for a language selection. For 1, read the greeting in Polish; for 2, in English. Then route to the appropriate language queue.") },
      ] },
      { id: "menu", label: tUi("IVR menu"), prompts: [
        { id: "menu0", title: tUi("Department selection"), prompt: tUi("Add a voice menu. Key 1 routes to Sales, 2 to Help, and 0 to Reception. Include no selection.") },
        { id: "menu1", title: tUi("No response"), prompt: tUi("If there is no selection in the menu, play the question again. If there is still no response, connect to Reception.") },
        { id: "menu2", title: tUi("Invalid key"), prompt: tUi("For an unsupported digit, read out the available options. After the second failed attempt, go to the General queue.") },
        { id: "menu3", title: tUi("Help submenu"), prompt: tUi("Expand only the Help branch. Add a choice between reporting a failure and checking an existing ticket.") },
        { id: "menu4", title: tUi("Customer number"), prompt: tUi("Before transferring to an agent, ask for a six-digit customer number. If there is no number, go to general service.") },
      ] },
      { id: "queue", label: tUi("Queues"), prompts: [
        { id: "queue0", title: tUi("VIP priority"), prompt: tUi("If the vip variable is true, set the call priority to 5 in the Service queue. Otherwise, set it to 3.") },
        { id: "queue1", title: tUi("Wait limit"), prompt: tUi("In the XYZ queue node, set the maximum wait time to 120 seconds. Leave the other settings unchanged.") },
        { id: "queue2", title: tUi("Change queue"), prompt: tUi("Find the transfer node to the Sales queue and change the target to Sales PL. Ask if there is more than one such node.") },
        { id: "queue3", title: tUi("On-call queue"), prompt: tUi("Add a schedule before the queue. During on-call hours route to the On-call team; at other times keep the existing route.") },
        { id: "queue4", title: tUi("Announcement"), prompt: tUi("Immediately before the queue, read out “Please wait a moment.” Wait for the announcement to end.") },
      ] },
      { id: "pencil", label: tUi("Editing"), prompts: [
        { id: "pencil0", title: tUi("Change greeting"), prompt: tUi("In the selected node, replace the text with “Good morning, this is the service department.” Keep the voice and language.") },
        { id: "pencil1", title: tUi("Insert step"), prompt: tUi("Between answering and the greeting, add a schedule check. Outside business hours, read out the message and disconnect.") },
        { id: "pencil2", title: tUi("Replace with audio"), prompt: tUi("Replace the selected prompt with a recording from the library. Ask me to choose the file and keep the subsequent route after it ends.") },
        { id: "pencil3", title: tUi("Describe branches"), prompt: tUi("Suggest clear node names based on the departments they lead to. Do not change the connections.") },
        { id: "pencil4", title: tUi("Arrange diagram"), prompt: tUi("Tidy the positions of the nodes from the initiator to the queues, limiting line crossings. Keep the configuration.") },
      ] },
      { id: "check", label: tUi("Validation"), prompts: [
        { id: "check0", title: tUi("Check the diagram"), prompt: tUi("Check the initiator, connections, and required settings. Point out specific nodes to fix without changing the draft.") },
        { id: "check1", title: tUi("Walk the paths"), prompt: tUi("Trace the connections on the diagram during and outside business hours. Indicate when the caller will hear the message and where they will be routed.") },
        { id: "check2", title: tUi("Missing resources"), prompt: tUi("List references to resources that are missing or whose names are ambiguous. Ask for a selection.") },
        { id: "check3", title: tUi("What will change?"), prompt: tUi("Compare the proposal with the current draft. List the added, changed, and removed nodes and connections.") },
        { id: "check4", title: tUi("Test scenarios"), prompt: tUi("Prepare test cases with input data, expected path, and outcome. Include errors and do not run integrations.") },
      ] },
    ]
    case "app": return [
      { id: "form", label: tUi("Forms"), prompts: [
        { id: "form0", title: tUi("Save contact"), prompt: tUi("After the form is submitted, save a new contact from the first name and email fields. Show the agent a confirmation or a save error message.") },
        { id: "form1", title: tUi("Create task"), prompt: tUi("After the form is submitted, create a task with the subject and case description. Return the operation result to the form.") },
        { id: "form2", title: tUi("Email required"), prompt: tUi("Before saving, check whether the email field is filled in. If it is empty, return an error to the form without saving.") },
        { id: "form3", title: tUi("API submission"), prompt: tUi("Pass the subject and description from the form to the specified API. On success, show a confirmation; on error, ask for a retry.") },
        { id: "form4", title: tUi("Start process"), prompt: tUi("After the form is submitted, start the published Complaints process. Pass the order number and return the status to the form.") },
      ] },
      { id: "http", label: tUi("HTTP"), prompts: [
        { id: "http0", title: tUi("Webhook"), prompt: tUi("Start with an HTTP request. If the ticket number is missing, end without saving. Otherwise, create a task.") },
        { id: "http1", title: tUi("Event type"), prompt: tUi("After the HTTP request, split handling by the event field into created, updated, and other events.") },
        { id: "http2", title: tUi("External API"), prompt: tUi("For the HTTP request, fetch case data from the selected integration based on case_id. Split the result and the error.") },
        { id: "http3", title: tUi("MCP tool"), prompt: tUi("After receiving the HTTP request, run the specified MCP tool. Ask about the tool and the mapping of required arguments.") },
        { id: "http4", title: tUi("Result for process"), prompt: tUi("After receiving the integration result via HTTP, return the result to the waiting process. Show the identifier mapping and the error path.") },
      ] },
      { id: "database", label: tUi("Data"), prompts: [
        { id: "database0", title: tUi("Search contact"), prompt: tUi("After the form is submitted, search for the contact by email address. Distinguish between a found record, no result, and a query error.") },
        { id: "database1", title: tUi("Update"), prompt: tUi("Update the contact's phone number for the given identifier. When the identifier is empty, skip the save and return an error to the form.") },
        { id: "database2", title: tUi("Field mapping"), prompt: tUi("Show how the form fields map to the save contact action. Point out missing mappings and ask me to select them.") },
        { id: "database3", title: tUi("Knowledge base"), prompt: tUi("Start with HTTP. Search the knowledge base for articles related to the subject. Handle an empty result and an error separately.") },
        { id: "database4", title: tUi("Read-only"), prompt: tUi("Check which actions save or delete data. Propose a test variant without modifying records.") },
      ] },
      { id: "branch", label: tUi("Logic"), prompts: [
        { id: "branch0", title: tUi("Ticket routing"), prompt: tUi("Use a condition to split urgent and regular tickets. Set the priority variable in each branch.") },
        { id: "branch1", title: tUi("AI decision"), prompt: tUi("Add an AI decision distinguishing payment and delivery questions. If the result is uncertain, create a task for manual verification.") },
        { id: "branch2", title: tUi("Summary"), prompt: tUi("Add an inference step that shortens the description to two sentences. On error, keep the original description.") },
        { id: "branch3", title: tUi("Check hours"), prompt: tUi("Check the support schedule. Save the result in a variable so that subsequent steps can distinguish on-call from office hours.") },
        { id: "branch4", title: tUi("Compound condition"), prompt: tUi("Run the process only if the form contains a case number and the complaint path is selected. Otherwise return a message.") },
      ] },
      { id: "check", label: tUi("Validation"), prompts: [
        { id: "check0", title: tUi("Check the diagram"), prompt: tUi("Check the initiator, connections, and required settings. Point out specific nodes to fix without changing the draft.") },
        { id: "check1", title: tUi("Walk the paths"), prompt: tUi("Trace sample valid data, a missing field, and an integration error. Provide the result of each path without calling services.") },
        { id: "check2", title: tUi("Missing resources"), prompt: tUi("List references to resources that are missing or whose names are ambiguous. Ask for a selection.") },
        { id: "check3", title: tUi("What will change?"), prompt: tUi("Compare the proposal with the current draft. List the added, changed, and removed nodes and connections.") },
        { id: "check4", title: tUi("Test scenarios"), prompt: tUi("Prepare test cases with input data, expected path, and outcome. Include errors and do not run integrations.") },
      ] },
    ]
    case "process": return [
      { id: "case", label: tUi("Processes"), prompts: [
        { id: "case0", title: tUi("Complaint"), prompt: tUi("Create a complaint process with a 48-hour deadline. Assign the Support team to fill in the “Complaint assessment” form. Close the case according to the decision to uphold or reject.") },
        { id: "case1", title: tUi("Application verification"), prompt: tUi("Send the application for verification via a form. When it requires completion, add a separate task to collect the missing information. End both paths.") },
        { id: "case2", title: tUi("Two approvals"), prompt: tUi("Schedule approval by the supervisor and the manager. If either person declines, close the case as rejected.") },
        { id: "case3", title: tUi("Customer intake"), prompt: tUi("Start with the customer data form, then assign document verification. End with the verification result.") },
        { id: "case4", title: tUi("Return handling"), prompt: tUi("If the order field indicates a return, assign the goods inspection form. Otherwise end with an out-of-scope status.") },
      ] },
      { id: "task", label: tUi("Tasks"), prompts: [
        { id: "task0", title: tUi("Select team"), prompt: tUi("Add a task with the published “Verification” form. Show the available queues with the task channel and ask to select a team.") },
        { id: "task1", title: tUi("Skills"), prompt: tUi("In the selected task, require Polish. Show matching skills and ask to select one.") },
        { id: "task2", title: tUi("Data correction"), prompt: tUi("Add the ability to return to the correction stage at most twice. After attempts are exhausted, route to the manager and end.") },
        { id: "task3", title: tUi("Employee decision"), prompt: tUi("After the form task, check the decision field. Show separate endings for approval and other results.") },
        { id: "task4", title: tUi("Change priority"), prompt: tUi("Raise the priority of the selected task. Keep the form, team, deadlines, and subsequent steps.") },
      ] },
      { id: "time", label: tUi("Deadlines"), prompts: [
        { id: "time0", title: tUi("Case SLA"), prompt: tUi("Set the deadline for the entire case to 48 hours. Do not change the deadlines of individual stages.") },
        { id: "time1", title: tUi("Task deadline"), prompt: tUi("Allocate 4 hours for the verification stage. Show how this limit relates to the total process time.") },
        { id: "time2", title: tUi("Warning"), prompt: tUi("In the verification task, add a warning before the deadline. Propose a threshold and ask for its approval.") },
        { id: "time3", title: tUi("No response"), prompt: tUi("Wait for the external result for up to 24 hours. After the time is exceeded, assign manual verification. End both paths.") },
        { id: "time4", title: tUi("Deadline review"), prompt: tUi("Compare the sum of the deadlines of subsequent stages with the deadline of the entire case and indicate the risk of overrun. Do not change anything.") },
      ] },
      { id: "link", label: tUi("Integrations"), prompts: [
        { id: "link0", title: tUi("Run App Flow"), prompt: tUi("Trigger a compatible App Flow with an HTTP initiator. Pass the case ID and add manual error handling.") },
        { id: "link1", title: tUi("Result from the system"), prompt: tUi("Request the integration and wait for the response. Separate the submission error, the received result, and the timeout.") },
        { id: "link2", title: tUi("MCP verification"), prompt: tUi("Add verification through the selected MCP tool. If there is no result, route the case to an employee.") },
        { id: "link3", title: tUi("AI analysis"), prompt: tUi("Summarize the case description before handing it over to an employee. On error, show them the original description.") },
        { id: "link4", title: tUi("Classification"), prompt: tUi("Add an AI decision choosing between billing and technical support. On an uncertain result, go to manual classification.") },
      ] },
      { id: "check", label: tUi("Validation"), prompts: [
        { id: "check0", title: tUi("Check the diagram"), prompt: tUi("Check the initiator, connections, and required settings. Point out specific nodes to fix without changing the draft.") },
        { id: "check1", title: tUi("Walk the paths"), prompt: tUi("Track approval, rejection, and deadline overrun. Indicate where the case may get stuck.") },
        { id: "check2", title: tUi("Missing resources"), prompt: tUi("List references to resources that are missing or whose names are ambiguous. Ask for a selection.") },
        { id: "check3", title: tUi("What will change?"), prompt: tUi("Compare the proposal with the current draft. List the added, changed, and removed nodes and connections.") },
        { id: "check4", title: tUi("Test scenarios"), prompt: tUi("Prepare test cases with input data, expected path, and outcome. Include errors and do not run integrations.") },
      ] },
    ]
    default: return []
  }
}
