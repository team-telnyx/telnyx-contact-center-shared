import { createTranslator } from 'next-intl';
import { withPermission } from '@/lib/authz/guard';
import { getPostgresPool } from '@/lib/postgres.mjs';
import { json, body } from '@/lib/admin-chat/browser-api';
import { copilotScreens } from '@/lib/admin-chat/workspaces.mjs';
import {
  deleteGroupSchema,
  deletePromptGroup,
  groupSchema,
  libraryAccess,
  listPromptGroups,
  savePromptGroup,
} from '@/lib/admin-chat/prompt-library.mjs';
import { loadUiMessages } from '@/lib/i18n/messages';
import { messageId } from '@/lib/i18n/locales.mjs';

const route = withPermission(
  copilotScreens,
  async (request, _context, authz) => {
    const url = new URL(request.url);
    const writing = request.method !== 'GET';
    if (
      writing &&
      request.headers.get('origin') !==
        new URL(process.env.APP_BASE_URL || process.env.NEXTAUTH_URL || url).origin
    )
      return json({}, 403);
    const access = libraryAccess(authz, url.searchParams, writing);
    const db = getPostgresPool();
    if (!writing) {
      const messages = await loadUiMessages(access.locale);
      const translate = createTranslator({ locale: access.locale, messages, namespace: 'ui' });
      const groups = await listPromptGroups(db, access, (text) => {
        const key = messageId(text);
        return Object.hasOwn(messages.ui, key) ? translate(key) : text;
      });
      return json({ groups });
    }
    if (request.method === 'DELETE') {
      await deletePromptGroup(db, access, await body(request, deleteGroupSchema));
      return json({ deleted: true });
    }
    return json(await savePromptGroup(db, access, await body(request, groupSchema)));
  },
  { webSessionOnly: true },
);

export { route as GET, route as POST, route as DELETE };
