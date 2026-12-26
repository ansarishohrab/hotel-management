export class ApiError extends Error {
  constructor(message, status, code) {
    super(message)
    this.name = 'ApiError'
    this.status = status
    this.code = code
  }
}

// Fall back to the Vite dev proxy path instead of crashing at import time
// when VITE_API_BASE_URL is not configured.
const apiBaseUrl = (import.meta.env.VITE_API_BASE_URL || '/api').replace(/\/+$/, '')

const REQUEST_TIMEOUT_MS = 15000

async function requestApi(user, path, options = {}) {
  if (!user) {
    throw new ApiError('Sign in before accessing your saved setup.')
  }

  const token = await user.getIdToken()
  let response
  const controller = new AbortController()
  const timeout = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS)

  try {
    response = await fetch(`${apiBaseUrl}${path}`, {
      ...options,
      signal: options.signal || controller.signal,
      headers: {
        ...(options.body ? { 'Content-Type': 'application/json' } : {}),
        Authorization: `Bearer ${token}`,
        ...options.headers,
      },
    })
  } catch (error) {
    if (error?.name === 'AbortError') {
      throw new ApiError('The API took too long to respond. Please try again.')
    }
    if (error instanceof TypeError) {
      throw new ApiError('Cannot reach the API. Check the backend service and your network connection.')
    }
    throw error
  } finally {
    clearTimeout(timeout)
  }

  if (response.status === 502 || response.status === 504) {
    throw new ApiError('The API is unavailable. Check the backend service.')
  }

  const contentType = response.headers.get('content-type') || ''
  if (!contentType.includes('application/json')) {
    throw new ApiError(`The API returned an unexpected response (${response.status}).`)
  }

  let data
  try {
    data = await response.json()
  } catch {
    throw new ApiError('The API returned an invalid response.')
  }

  if (!response.ok) {
    throw new ApiError(data.error || `The API request failed (${response.status}).`, response.status, data.code)
  }

  return data
}

export function getOnboarding(user) {
  return requestApi(user, '/onboarding')
}

export function saveProfile(user, profile) {
  return requestApi(user, '/onboarding/profile', {
    method: 'PUT',
    body: JSON.stringify(profile),
  })
}

export function getProfile(user) {
  return requestApi(user, '/onboarding/profile').then((data) => data.profile)
}

// Same endpoint as onboarding; the backend keys the profile to the caller's
// Firebase UID, so a user can only ever read or update their own profile.
export function updateProfile(user, profile) {
  return saveProfile(user, profile).then((data) => data.profile)
}

export function saveHotel(user, hotel) {
  return requestApi(user, '/onboarding/hotel', {
    method: 'PUT',
    body: JSON.stringify(hotel),
  }).then((data) => data.hotel)
}

export function getRooms(user) {
  return requestApi(user, '/rooms')
}

export function createRoom(user, room) {
  return requestApi(user, '/rooms', {
    method: 'POST',
    body: JSON.stringify(room),
  }).then((data) => data.room)
}

export function updateRoom(user, roomId, room) {
  return requestApi(user, `/rooms/${roomId}`, {
    method: 'PUT',
    body: JSON.stringify(room),
  }).then((data) => data.room)
}

export function deleteRoom(user, roomId) {
  return requestApi(user, `/rooms/${roomId}`, {
    method: 'DELETE',
  })
}

export function updateRoomStatus(user, roomId, status) {
  return requestApi(user, `/rooms/${roomId}/status`, {
    method: 'PATCH',
    body: JSON.stringify({ status }),
  }).then((data) => data.room)
}

export function logActivity(user, action) {
  return requestApi(user, '/activity', {
    method: 'POST',
    body: JSON.stringify({ action }),
  })
}

export function getBookings(user) {
  return requestApi(user, '/bookings').then((data) => data.bookings)
}

export function createBooking(user, booking) {
  return requestApi(user, '/bookings', {
    method: 'POST',
    body: JSON.stringify(booking),
  }).then((data) => data.booking)
}

export function updateBookingStatus(user, bookingId, status) {
  return requestApi(user, `/bookings/${bookingId}/status`, {
    method: 'PATCH',
    body: JSON.stringify({ status }),
  }).then((data) => data.booking)
}

// Owner analytics. The backend only answers these for emails listed in its
// ADMIN_EMAILS setting; everyone else gets a 403 ApiError.
export function getAdminMe(user) {
  return requestApi(user, '/admin/me')
}

export function getAdminAnalytics(user, { days = 30, limit = 50 } = {}) {
  return requestApi(user, `/admin/analytics?days=${days}&limit=${limit}`)
}
