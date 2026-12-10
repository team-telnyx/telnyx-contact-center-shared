import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "./helpers/ui-source.mjs";

const callFlowEditor = readFileSync(
  new URL("../app/(portal)/admin/call-flows/[id]/page.jsx", import.meta.url),
  "utf8"
);
const workflowEditor = readFileSync(
  new URL("../app/(portal)/admin/workflows/[id]/page.jsx", import.meta.url),
  "utf8"
);
const callFlowList = readFileSync(
  new URL("../app/(portal)/admin/call-flows/page.jsx", import.meta.url),
  "utf8"
);

const rail = readFileSync(new URL("../components/admin/AutomationsSectionNav.jsx", import.meta.url), "utf8");
const workspace = readFileSync(new URL("../components/admin/WorkflowCopilotWorkspace.jsx", import.meta.url), "utf8");

test("editor rails pin Exit above permission-gated Copilot and leave section links on lists", () => {
  assert.match(rail, /id: "exit", label: "Exit", icon: IconLogout, tone: "exit"/);
  assert.match(rail, /fixedItems=\{\[EXIT\]\}[\s\S]*items=\{onToggleCopilot \? \[COPILOT\] : \[\]\}/);
  assert.match(rail, /items=\{AUTOMATION_ITEMS\}[\s\S]*screenGroup="admin.automations"/);
  assert.doesNotMatch(rail, /Prompt templates|max-lg:hidden/);
  for (const source of [callFlowEditor, workflowEditor, workspace]) {
    const shells = source.match(/<AutomationsSectionPage\b[^>]+/g);
    assert.ok(shells?.length && shells.every(shell => /\beditor\b/.test(shell)));
    assert.doesNotMatch(source, /id:\s*"templates"/);
  }
  assert.match(callFlowEditor, /exitHref=\{`\/admin\/call-flows\?kind=\$\{activeFlowTab\}/);
  assert.match(workspace, /onNavigate=\{navigate\}/);
});

test("workflow editor exposes actions in the main header without duplicate Back/name row", () => {
  assert.match(workflowEditor, /<AdminPageHeader[\s\S]*?actions=\{review \? null : workflowActions\}/);
  assert.match(workflowEditor, /<WorkflowCopilotWorkspace\b[^>]*onReview=\{setReview\}/);
  assert.doesNotMatch(workflowEditor, />\s*Back\s*</);
  assert.doesNotMatch(workflowEditor, /text-lg font-semibold.*workflow\?\.name/);
});

test("automation editors guard rail and global link navigation with the custom unsaved dialog", () => {
  for (const editor of [callFlowEditor, workflowEditor]) {
    assert.match(editor, /onNavigate=\{requestNavigation\}/);
    assert.match(editor, /document\.addEventListener\("click", handleDocumentNavigation, true\)/);
    assert.match(editor, /<AlertDialogTitle>Unsaved Changes<\/AlertDialogTitle>/);
    assert.match(editor, /Leave without saving/);
    assert.match(editor, /addEventListener\("beforeunload"/);
  }
});

test("workflow item edits contribute to the page-level dirty state", () => {
  assert.match(workflowEditor, /onDirtyChange=\{setItemEditorDirty\}/);
  assert.match(workflowEditor, /workflowDetailsDirty \|\|[\s\S]*itemEditorDirty/);
});

test("Call & App Flows uses the same colored icon action pattern as Workflows", () => {
  assert.match(callFlowList, /IconEdit className="size-4"/);
  assert.match(callFlowList, /text-telnyx-green[\s\S]*title="Edit flow"/);
  assert.match(callFlowList, /text-blue-500[\s\S]*title="Duplicate flow"/);
  assert.match(callFlowList, /text-violet-500[\s\S]*title="Export flow"/);
  assert.match(callFlowList, /text-red-500[\s\S]*title="Delete flow"/);
  assert.doesNotMatch(callFlowList, /IconPencil/);
});

test("Call & App Flows uses the Workflows paging pattern", () => {
  assert.match(callFlowList, /const \[pageSize, setPageSize\] = useState\(10\)/);
  assert.match(callFlowList, /Rows per page/);
  for (const size of ["10", "25", "50", "100"]) {
    assert.match(callFlowList, new RegExp(`<SelectItem value="${size}">${size}<\\/SelectItem>`));
  }
  assert.match(callFlowList, /Page \{page\} of \{totalPages\}/);
  assert.match(callFlowList, /Total: \{total\}/);
  assert.match(callFlowList, /size="sm"[\s\S]*IconChevronsLeft/);
  assert.doesNotMatch(callFlowList, /size="icon"[\s\S]*IconChevronsLeft/);
});
