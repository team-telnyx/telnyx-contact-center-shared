export function getUserInitials(user) {
  if (!user) return 'UN';
  if (user.firstName && user.lastName) {
    return `${user.firstName[0] || ''}${user.lastName[0] || ''}`.toUpperCase();
  }
  if (user.name) {
    const parts = user.name.trim().split(/\s+/);
    if (parts.length >= 2) {
      return `${parts[0][0] || ''}${parts[parts.length - 1][0] || ''}`.toUpperCase();
    }
    if (parts.length === 1 && parts[0].length > 0) {
      return parts[0][0].toUpperCase();
    }
  }
  if (user.email) {
    return user.email[0].toUpperCase();
  }
  return 'UN';
}

export function profileImage(user) {
  const src = user?.profilePictureUri || user?.image || user?.profile_picture_uri;
  if (typeof src !== 'string' || !src) return undefined;
  return /^(?:data:|https?:|\/)/i.test(src) ? src : '/' + src;
}
