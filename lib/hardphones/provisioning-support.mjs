// Bootstrap installs device-specific HTTPS credentials on every supported
// vendor. Remote web automation remains limited to verified device protocols.
export function provisioningSupport(phone) {
  const bootstrap = ['polycom', 'yealink', 'audiocodes'].includes(phone?.vendor);
  const remote = phone?.vendor === 'polycom'
    || (phone?.vendor === 'yealink' && phone.model === 'T22P')
    || (phone?.vendor === 'audiocodes' && ['420HD', '440HD'].includes(phone.model));
  return { bootstrap, remote };
}
