import {
  getPhoneNumber,
  getPhoneSipConnection,
  hardphoneMacFromSipConnection,
  isHardphoneSipConnection,
  listTelnyxPhoneNumbers,
  clearPhoneSipConnectionCallerId,
} from "./credentials.mjs";
import { createDiagnosticLogger } from "../diagnostic-logger.mjs";

const logger = createDiagnosticLogger("contact-center.hardphone-cti");

// Independent of outbound_caller_id_configured, which protects an explicitly
// selected DID. Older phones already have that flag while still carrying ANI.
// Bind completion to the connection so replacing it permits a new cleanup.
export async function clearLegacyHardphoneCallerId(pool, phone, connectionId = phone.telnyx_connection_id || phone.telnyx_credential_id) {
  if (!pool || !phone.id || !connectionId || !process.env.TELNYX_API_KEY
      || phone.settings?.caller_id_override_cleared_connection_id === connectionId) return phone;
  try {
    const connection = await clearPhoneSipConnectionCallerId({ connectionId });
    if (connection?.id !== connectionId || !connection.outbound || connection.outbound.ani_override) return phone;
    const { rows } = await pool.query(
      `UPDATE hp_phones
       SET settings = jsonb_set(COALESCE(settings, '{}'::jsonb),
         '{caller_id_override_cleared_connection_id}', to_jsonb($2::text)), updated_at = NOW()
       WHERE id = $1 AND COALESCE(telnyx_connection_id, telnyx_credential_id) = $2
       RETURNING settings`,
      [phone.id, connectionId],
    );
    return rows.length ? { ...phone, settings: rows[0].settings } : phone;
  } catch {
    // Leave the marker unset on API/DB failure, so the next sync retries.
    // Do not log the provider response (it can contain SIP credentials).
    logger.warn("hardphone_caller_id_cleanup_failed", { phoneId: phone.id });
    return phone;
  }
}

async function clearLegacyHardphoneCallerIds(pool, phones) {
  const result = [...phones];
  let next = 0;
  // A first migration can include hundreds of phones. Bound provider/DB load
  // and let HTTP callers schedule this work after their response via Next after.
  await Promise.all(Array.from({ length: Math.min(4, phones.length) }, async () => {
    while (next < phones.length) {
      const index = next++;
      result[index] = await clearLegacyHardphoneCallerId(pool, phones[index]);
    }
  }));
  return result;
}

function phoneNumberConnectionId(number = {}) {
  return number?.connection_id || number?.voice?.connection_id || null;
}

async function findHardphoneForConnection(pool, connectionId) {
  if (!pool || !connectionId) return null;
  const { rows } = await pool.query(
    `SELECT id, mac, telnyx_connection_id, telnyx_credential_id, settings FROM hp_phones
     WHERE telnyx_connection_id = $1 OR telnyx_credential_id = $1
     LIMIT 1`,
    [connectionId],
  );
  if (rows.length) return rows[0];

  let connection = null;
  try {
    connection = await getPhoneSipConnection(connectionId);
  } catch {
    return null;
  }
  if (!connection || !isHardphoneSipConnection(connection)) return null;
  const mac = hardphoneMacFromSipConnection(connection);
  if (!mac) return null;
  const byMac = await pool.query(
    `SELECT id, mac, telnyx_connection_id, telnyx_credential_id, settings FROM hp_phones WHERE mac = $1 LIMIT 1`,
    [mac.toLowerCase()],
  );
  return byMac.rows[0] || null;
}

export async function syncHardphonePhoneNumberAssignment(pool, phoneNumberOrId) {
  if (!pool || !phoneNumberOrId) return null;
  const number = typeof phoneNumberOrId === "string" ? await getPhoneNumber(phoneNumberOrId) : phoneNumberOrId;
  if (!number?.id || !number?.phone_number) return null;
  const connectionId = phoneNumberConnectionId(number);
  const numberValue = number.phone_number;

  const currentRows = await pool.query(
    `SELECT id FROM hp_phones
     WHERE (assigned_phone_number_id = $1 OR assigned_phone_number = $2)
       AND COALESCE(settings->>'outbound_caller_id_configured','false') <> 'true'`,
    [number.id, numberValue],
  );

  const targetPhone = connectionId ? await findHardphoneForConnection(pool, connectionId) : null;
  const targetPhoneId = targetPhone?.id || null;

  for (const row of currentRows.rows) {
    if (row.id !== targetPhoneId) {
      await pool.query(
        `UPDATE hp_phones
         SET assigned_phone_number_id = NULL, assigned_phone_number = NULL, updated_at = NOW()
         WHERE id = $1`,
        [row.id],
      );
    }
  }

  if (!targetPhoneId) return null;
  // The MAC fallback may locate inventory whose connection ID is still stale.
  // Clear the verified incoming connection; the guarded UPDATE only marks it
  // once inventory actually points at that connection.
  await clearLegacyHardphoneCallerId(pool, targetPhone, connectionId);
  if (targetPhone.settings?.outbound_caller_id_configured) return null;
  await pool.query(
    `UPDATE hp_phones
     SET assigned_phone_number_id = $2, assigned_phone_number = $3, updated_at = NOW()
     WHERE id = $1 AND COALESCE(settings->>'outbound_caller_id_configured','false') <> 'true'`,
    [targetPhoneId, number.id, numberValue],
  );
  return { phone_id: targetPhoneId, assigned_phone_number_id: number.id, assigned_phone_number: numberValue };
}

export async function syncHardphonePhoneNumbersFromTelnyx(pool, phones = [], { scheduleCleanup } = {}) {
  if (!pool || !phones.length || !process.env.TELNYX_API_KEY) return phones;
  const connectionIds = new Set(phones.map((phone) => phone.telnyx_connection_id || phone.telnyx_credential_id).filter(Boolean));
  if (!connectionIds.size) return phones;
  let cleanedPhones = phones;
  if (scheduleCleanup) scheduleCleanup(() => clearLegacyHardphoneCallerIds(pool, phones));
  else cleanedPhones = await clearLegacyHardphoneCallerIds(pool, phones);
  if (cleanedPhones.every(phone => phone.settings?.outbound_caller_id_configured)) return cleanedPhones;
  let numbers = [];
  try {
    numbers = await listTelnyxPhoneNumbers({ limit: 250 });
  } catch {
    return cleanedPhones;
  }
  const byConnection = new Map();
  for (const number of numbers) {
    const connectionId = phoneNumberConnectionId(number);
    if (connectionId && connectionIds.has(connectionId)) byConnection.set(connectionId, number);
  }
  const nextPhones = [];
  for (const phone of cleanedPhones) {
    if (phone.settings?.outbound_caller_id_configured) { nextPhones.push(phone); continue; }
    const connectionId = phone.telnyx_connection_id || phone.telnyx_credential_id || null;
    const number = connectionId ? byConnection.get(connectionId) : null;
    if (number?.id && (phone.assigned_phone_number_id !== number.id || phone.assigned_phone_number !== number.phone_number)) {
      await pool.query(
        `UPDATE hp_phones
         SET assigned_phone_number_id = $2, assigned_phone_number = $3, updated_at = NOW()
         WHERE id = $1`,
        [phone.id, number.id, number.phone_number],
      );
      nextPhones.push({ ...phone, assigned_phone_number_id: number.id, assigned_phone_number: number.phone_number });
    } else if (!number && (phone.assigned_phone_number_id || phone.assigned_phone_number)) {
      await pool.query(
        `UPDATE hp_phones
         SET assigned_phone_number_id = NULL, assigned_phone_number = NULL, updated_at = NOW()
         WHERE id = $1`,
        [phone.id],
      );
      nextPhones.push({ ...phone, assigned_phone_number_id: null, assigned_phone_number: null });
    } else {
      nextPhones.push(phone);
    }
  }
  return nextPhones;
}
