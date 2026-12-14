// Shared between the mailbox editor and the server. Never route account mail to agents.
export const notificationUsername = "cc-notifications";

export function isNotificationInbox(inbox) {
  const email = inbox?.address || inbox?.email || inbox?.email_address;
  return email?.toLowerCase().split("@")[0] === notificationUsername;
}

export function notificationAddress(mailboxes, configuredDomain) {
  const domains = new Set(mailboxes.map(row => row.address.split("@")[1]?.toLowerCase()).filter(Boolean));
  const domain = configuredDomain || (domains.size === 1 ? [...domains][0] : null);
  return domain ? notificationUsername + "@" + domain : null;
}
