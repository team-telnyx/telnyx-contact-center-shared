// The DNS resource may include a required MX even when inbound is disabled.
export function dnsInstructions(domain, records) {
  const hasMx = records.some(row => row.record_type === "MX");
  const lines = ["DNS records for " + (domain.domain || domain.name)];
  if (hasMx) {
    lines.push("Use a dedicated subdomain. Changing existing MX records can interrupt mail delivery. Check with your DNS administrator first.");
  }
  lines.push("Type\tHost\tPriority\tValue\tRequirement");
  for (const row of records) {
    lines.push([row.record_type, row.host, row.priority ?? "", row.value, row.required ? "Required" : "Recommended"].join("\t"));
  }
  return lines.join("\n");
}
