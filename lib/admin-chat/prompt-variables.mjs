const objectKinds = {
  FLOW:'flow', WORKFLOW:'workflow', STATUS:'status',
  USER: 'user',
  USERNAME: 'user',
  QID: 'queue',
  QNAME: 'queue',
  QUEUE: 'queue',
  Q: 'queue',
  QA: 'queue',
  QB: 'queue',
  TEAM: 'team',
  SKILL: 'skill',
  APPLICATION: 'application',
  ASSISTANT: 'assistant',
  NUMBER: 'number',
  PHONE_NUMBER: 'number',
  PROFILE: 'profile',
  MAILBOX: 'mailbox',
  SCHEDULE: 'schedule',
  OLD_CODE: 'wrapup',
  NEW_CODE: 'wrapup',
  WRAPUP_CODE: 'wrapup',
};

// Resource variables open a picker. Free-text parameters remain editable in the composer.
export function templateTokens(workspace) {
  const personal = ['USERNAME', 'DATE_RANGE'];
  const queues = ['Q', 'QID', 'QName', 'QA', 'QB', 'QUEUES', 'CHART_TYPE'];
  if (workspace === 'agent') return personal;
  if (workspace === 'supervisor') return [...queues, 'REPORT_TEAM','REPORT_AGENT','ASSISTANT', ...personal];
  return [
    ...queues,
    ...personal,
    'FLOW','FLOW_A','FLOW_B','WORKFLOW','WORKFLOW_A','WORKFLOW_B','STATUS','STATUS_A','STATUS_B','VOICE','STT_MODEL','MODEL',
    'NEW_EMAIL',
    'FIRST_NAME',
    'LAST_NAME',
    'ROLE',
    'SOURCE_ADDRESS','DESTINATION_ADDRESS','WORK_ITEM_ID','SESSION_ID',
    'CONVERSATION_ID',
    'USER_ID',
    'USER_A',
    'USER_B',
    'QUEUE',
    'QUEUE_ID',
    'QUEUE_A',
    'QUEUE_B',
    'TEAM',
    'TEAM_A',
    'TEAM_B',
    'SKILL',
    'ASSISTANT',
    'APPLICATION',
    'APPLICATION_NAME',
    'PROFILE',
    'MAILBOX',
    'SCHEDULE',
    'WRAPUP_CODE',
    'OLD_CODE',
    'NEW_CODE',
    'NUMBER',
    'NAME',
    'DESCRIPTION',
    'LANGUAGE',
    'REASON',
    'SECONDS',
    'TIME_ZONE',
    'VERSION_ID',
    'TEST_ID',
    'OPERATION_ID',
    'RUN_ID',
  ];
}

export function variableCompletion(text, caret) {
  const match = text.slice(0, caret).match(/<([a-z0-9_]{0,60})$/i);
  if (!match) return null;
  const suffix = text.slice(caret).match(/^[a-z0-9_]*>/i)?.[0] || '';
  return { start: caret - match[0].length, end: caret + suffix.length, query: match[1].toUpperCase() };
}

export function promptVariables(text, group) {
  const tokens = [];
  for (const match of text.matchAll(/<([A-Z][A-Z0-9_]{0,60})>/gi)) {
    const key = match[1].toUpperCase();
    const base = key.replace(/_(?:A|B|NAME|ID)$/, '');
    let kind = objectKinds[base];
    kind = { REPORT_TEAM:'reportTeam', REPORT_AGENT:'reportAgent', QUEUES: 'reportQueue', DATE_RANGE: 'period', CHART_TYPE: 'chart' }[key] || kind;
    if (key === 'NAME' && group === 'teams') kind = 'team';
    if (key === 'APPLICATION_NAME' && group === 'voice') kind = 'texml';
    if (kind)
      tokens.push({
        token: match[0],
        kind,
        start: match.index,
        end: match.index + match[0].length,
        useId: key === 'QID' || key.endsWith('_ID'),
      });
  }
  return tokens;
}

export const emptyDraft = { text: '', references: [], group: null };

// Preserve a selected object's identity only while its full name survives an edit.
export function editDraft(draft, text, caret = text.length) {
  if (text === draft.text) return draft;
  let start = 0;
  let oldEnd = draft.text.length;
  let newEnd = text.length;
  while (newEnd > caret && oldEnd > 0 && text[newEnd - 1] === draft.text[oldEnd - 1]) {
    oldEnd--;
    newEnd--;
  }
  while (start < newEnd && start < oldEnd && text[start] === draft.text[start]) start++;
  const shift = text.length - draft.text.length;
  const references = draft.references.flatMap((ref) => {
    const end = ref.start + ref.label.length;
    const word = /[\p{L}\p{N}_]/u;
    if (end <= start) {
      if (end === start && word.test(text[start] || '') && word.test(ref.label.at(-1))) return [];
      return [ref];
    }
    if (ref.start >= oldEnd) {
      const moved = ref.start + shift;
      if (ref.start === oldEnd && word.test(text[moved - 1] || '') && word.test(ref.label[0])) return [];
      return [{ ...ref, start: moved }];
    }
    return [];
  });
  return { ...draft, text, references };
}

export function selectPromptObject(draft, variable, item) {
  const { start, end, token, kind, useId } = variable;
  if (draft.text.slice(start, end) !== token) return draft;
  const items = Array.isArray(item) ? item : [item];
  if (!items.length) return draft;
  let cursor = start;
  const selected = items.map(({ id, name }) => {
    const label = useId ? id : name;
    const reference = { start: cursor, label, kind, id };
    cursor += label.length + 2;
    return reference;
  });
  const label = selected.map((ref) => ref.label).join(', ');
  const text = draft.text.slice(0, start) + label + draft.text.slice(end);
  if (text.length > 4000 || draft.references.length + selected.length > 100) return draft;
  const updated = editDraft(draft, text, start + label.length);
  return { ...updated, references: [...updated.references, ...selected] };
}
