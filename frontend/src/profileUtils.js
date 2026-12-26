export const PROFILE_ROLES = ['Owner', 'General manager', 'Front desk manager', 'Other']
export const PROFILE_NAME_MAX_LENGTH = 80

export function getInitials(fullName, fallback = '') {
  const parts = (fullName || '').trim().split(/\s+/).filter(Boolean)
  if (parts.length === 0) return (fallback || 'R').charAt(0).toUpperCase()
  return parts.slice(0, 2).map((part) => part.charAt(0).toUpperCase()).join('')
}
