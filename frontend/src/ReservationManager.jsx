import { useEffect, useMemo, useRef, useState } from 'react'
import { createBooking, getBookings, updateBookingStatus } from './api'
import { ConfirmDialog } from './ConfirmDialog'
import { useFocusTrap, useSlashSearch, useToast } from './ux'

const bookingStatuses = ['All reservations', 'Booked', 'Checked-in', 'Checked-out', 'Cancelled']

function localDateValue(date) {
  const year = date.getFullYear()
  const month = String(date.getMonth() + 1).padStart(2, '0')
  const day = String(date.getDate()).padStart(2, '0')
  return `${year}-${month}-${day}`
}

function addOneDay(value) {
  const [year, month, day] = value.split('-').map(Number)
  return new Date(Date.UTC(year, month - 1, day + 1)).toISOString().slice(0, 10)
}

function getDefaultDates() {
  const arrival = new Date()
  const departure = new Date(arrival)
  departure.setDate(departure.getDate() + 1)
  return {
    checkInDate: localDateValue(arrival),
    checkOutDate: localDateValue(departure),
  }
}

function getNightCount(checkInDate, checkOutDate) {
  const arrival = Date.parse(`${checkInDate}T00:00:00Z`)
  const departure = Date.parse(`${checkOutDate}T00:00:00Z`)
  return Math.max(0, (departure - arrival) / 86400000)
}

function formatDate(value, locale) {
  return new Intl.DateTimeFormat(locale, {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    timeZone: 'UTC',
  }).format(new Date(`${value}T00:00:00Z`))
}

function formatTimestamp(value, locale) {
  if (!value) return ''
  return new Intl.DateTimeFormat(locale, {
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  }).format(new Date(value))
}

function getErrorMessage(error, fallback) {
  return error instanceof Error ? error.message : fallback
}

function getInitialForm(roomId = '') {
  return {
    roomId,
    guestName: '',
    guestEmail: '',
    guestPhone: '',
    guestCount: '1',
    ...getDefaultDates(),
  }
}

function ReservationManager({ user, rooms, locale, formatRate, initialRoomId, bookingRequestId = 0, onBookingRequestHandled, onRoomStatusChanged }) {
  const [bookings, setBookings] = useState([])
  const [isLoading, setIsLoading] = useState(true)
  const [loadError, setLoadError] = useState('')
  const [actionError, setActionError] = useState('')
  const [search, setSearch] = useState('')
  const [activeFilter, setActiveFilter] = useState('All reservations')
  const [isBookingOpen, setIsBookingOpen] = useState(false)
  const [bookingForm, setBookingForm] = useState(() => getInitialForm())
  const [formError, setFormError] = useState('')
  const [isSavingBooking, setIsSavingBooking] = useState(false)
  const [pendingBookingId, setPendingBookingId] = useState('')
  const [pendingConfirmation, setPendingConfirmation] = useState(null)
  const [isRefreshing, setIsRefreshing] = useState(false)
  const [todayValue] = useState(() => localDateValue(new Date()))
  const searchInputRef = useRef(null)
  const bookingDialogRef = useRef(null)
  const { showToast, toastElement } = useToast()
  useSlashSearch(searchInputRef)
  useFocusTrap(bookingDialogRef, isBookingOpen)

  useEffect(() => {
    let active = true
    getBookings(user)
      .then((loadedBookings) => {
        if (!active) return
        setBookings(loadedBookings)
        setLoadError('')
      })
      .catch((error) => {
        if (active) setLoadError(getErrorMessage(error, 'Could not load reservations. Please try again.'))
      })
      .finally(() => {
        if (active) setIsLoading(false)
      })

    return () => {
      active = false
    }
  }, [user])

  useEffect(() => {
    if (!isBookingOpen) return undefined

    const closeOnEscape = (event) => {
      if (event.key === 'Escape' && !isSavingBooking) setIsBookingOpen(false)
    }
    window.addEventListener('keydown', closeOnEscape)
    return () => window.removeEventListener('keydown', closeOnEscape)
  }, [isBookingOpen, isSavingBooking])

  const counts = useMemo(() => ({
    total: bookings.length,
    booked: bookings.filter((booking) => booking.status === 'Booked').length,
    checkedIn: bookings.filter((booking) => booking.status === 'Checked-in').length,
  }), [bookings])

  const filteredBookings = useMemo(() => {
    const query = search.trim().toLowerCase()

    return bookings
      .filter((booking) => {
        const matchesStatus = activeFilter === 'All reservations' || booking.status === activeFilter
        const matchesSearch = !query
          || booking.guestName.toLowerCase().includes(query)
          || booking.roomNumber.toLowerCase().includes(query)
          || booking.guestEmail.toLowerCase().includes(query)
          || booking.guestPhone.toLowerCase().includes(query)
        return matchesStatus && matchesSearch
      })
      .sort((first, second) => first.checkInDate.localeCompare(second.checkInDate))
  }, [activeFilter, bookings, search])

  const selectedRoom = rooms.find((room) => room.id === bookingForm.roomId)
  const bookingTotal = selectedRoom
    ? selectedRoom.nightlyRate * getNightCount(bookingForm.checkInDate, bookingForm.checkOutDate)
    : 0

  const refreshBookings = async () => {
    // Keep existing rows visible while refreshing.
    setIsRefreshing(true)
    try {
      setBookings(await getBookings(user))
      setLoadError('')
    } catch (error) {
      setLoadError(getErrorMessage(error, 'Could not load reservations. Please try again.'))
    } finally {
      setIsRefreshing(false)
      setIsLoading(false)
    }
  }

  const openBookingForm = () => {
    const bookableRooms = rooms.filter((room) => !['Cleaning', 'Maintenance'].includes(room.status))
    const preferredRoom = bookableRooms.find((room) => room.id === initialRoomId)
    setBookingForm(getInitialForm(preferredRoom?.id || bookableRooms[0]?.id || ''))
    setFormError('')
    setIsBookingOpen(true)
  }

  // "Book" on a room card lands here with a booking request: open the
  // New booking dialog straight away, room preselected, instead of
  // making the user click New booking again. The parent clears the
  // request once handled so later manual visits don't reopen it.
  useEffect(() => {
    if (!bookingRequestId) return
    openBookingForm()
    onBookingRequestHandled?.()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [bookingRequestId])

  const updateBookingForm = (field) => (event) => {
    const value = event.target.value
    const next = { ...bookingForm, [field]: value }
    if (field === 'checkInDate' && value && next.checkOutDate <= value) {
      next.checkOutDate = addOneDay(value)
    }
    setBookingForm(next)
    // No min attribute on the date inputs: native pickers clamp past dates
    // silently, so validation here is what gives the user explicit feedback.
    if (field === 'checkInDate' && value && value < localDateValue(new Date())) {
      setFormError('Arrival cannot be in the past. Choose today or a future date.')
    } else if (
      field === 'checkOutDate'
      && value
      && next.checkInDate
      && value <= next.checkInDate
    ) {
      setFormError('Departure must be after arrival.')
    } else {
      setFormError('')
    }
  }

  const handleCreateBooking = async (event) => {
    event.preventDefault()
    setFormError('')

    const today = localDateValue(new Date())
    if (bookingForm.checkInDate < today) {
      setFormError('Arrival cannot be in the past.')
      return
    }
    if (bookingForm.checkOutDate <= bookingForm.checkInDate) {
      setFormError('Departure must be after arrival.')
      return
    }
    const guestEmail = bookingForm.guestEmail.trim()
    const guestPhone = bookingForm.guestPhone.trim()
    if (!guestEmail && !guestPhone) {
      setFormError('Add the guest’s email or phone number so you can reach them.')
      return
    }
    if (guestEmail && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(guestEmail)) {
      setFormError('Enter a valid guest email address.')
      return
    }
    if (guestPhone && !/^[+()\-\s\d]{7,20}$/.test(guestPhone)) {
      setFormError('Enter a valid guest phone number.')
      return
    }
    const guestCount = Number(bookingForm.guestCount)
    if (!Number.isInteger(guestCount) || guestCount < 1) {
      setFormError('Guest count must be at least 1.')
      return
    }
    if (selectedRoom && guestCount > selectedRoom.capacity) {
      setFormError(`Room ${selectedRoom.roomNumber} sleeps up to ${selectedRoom.capacity} guests.`)
      return
    }

    setIsSavingBooking(true)
    try {
      const booking = await createBooking(user, {
        ...bookingForm,
        guestName: bookingForm.guestName.trim(),
        guestEmail: bookingForm.guestEmail.trim(),
        guestPhone: bookingForm.guestPhone.trim(),
        guestCount: Number(bookingForm.guestCount),
      })
      setBookings((current) => [...current, booking])
      setIsBookingOpen(false)
      showToast(`Booking created for ${booking.guestName}.`)
    } catch (error) {
      setFormError(getErrorMessage(error, 'Could not save this reservation. Please try again.'))
    } finally {
      setIsSavingBooking(false)
    }
  }

  const requestStatusChange = (booking, status) => {
    const isEarlyCheckIn = status === 'Checked-in' && todayValue < booking.checkInDate
    const confirmations = {
      Cancelled: {
        title: 'Cancel this reservation?',
        message: `Cancel the reservation for ${booking.guestName} (room ${booking.roomNumber}, ${formatDate(booking.checkInDate, locale)} – ${formatDate(booking.checkOutDate, locale)})? The dates will be released for other guests.`,
        confirmLabel: 'Cancel reservation',
        cancelLabel: 'Keep reservation',
        destructive: true,
      },
      'Checked-in': isEarlyCheckIn
        ? {
          title: 'Check in early?',
          message: `${booking.guestName} arrives on ${formatDate(booking.checkInDate, locale)}. Check in early to room ${booking.roomNumber}?`,
          confirmLabel: 'Check in early',
        }
        : {
          title: 'Check in guest?',
          message: `Check in ${booking.guestName} to room ${booking.roomNumber}?`,
          confirmLabel: 'Check in',
        },
      'Checked-out': {
        title: 'Check out guest?',
        message: `Check out ${booking.guestName} from room ${booking.roomNumber}? The room will be marked for cleaning.`,
        confirmLabel: 'Check out',
      },
    }
    setPendingConfirmation({ booking, status, ...confirmations[status] })
  }

  const handleStatusChange = async (booking, status) => {
    setPendingBookingId(booking.id)
    setActionError('')
    try {
      const updatedBooking = await updateBookingStatus(user, booking.id, status)
      setBookings((current) => current.map((item) => item.id === booking.id ? updatedBooking : item))
      if (status === 'Checked-in' || status === 'Checked-out') await onRoomStatusChanged()
      showToast(`${booking.guestName}: ${status.toLowerCase()}.`)
    } catch (error) {
      setActionError(getErrorMessage(error, 'Could not update this reservation. Please try again.'))
    } finally {
      setPendingBookingId('')
      setPendingConfirmation(null)
    }
  }

  return (
    <div className="dashboard-content reservations-content">
      <div className="dashboard-heading">
        <div>
          <p className="dashboard-eyebrow">GUEST STAYS</p>
          <h1>Reservations <span>{isLoading ? '…' : counts.total}</span></h1>
          <p className="dashboard-subtitle">Create bookings and manage guest arrivals and departures.</p>
        </div>
        <button className="add-room-button" type="button" onClick={openBookingForm} disabled={!rooms.some((room) => !['Cleaning', 'Maintenance'].includes(room.status))}>
          <svg viewBox="0 0 24 24" fill="none" aria-hidden="true"><path d="M12 5v14M5 12h14" /></svg>
          New booking
        </button>
      </div>

      <div className="room-stat-grid reservation-stat-grid" aria-label="Reservation summary">
        <article className="room-stat-card">
          <span className="stat-icon stat-icon-green"><span className="stat-dot" /></span>
          <div><span className="stat-label">Total reservations</span><strong>{isLoading ? '…' : counts.total}</strong><small>All guest stays</small></div>
        </article>
        <article className="room-stat-card">
          <span className="stat-icon stat-icon-amber"><span className="reservation-status-dot booked-dot" /></span>
          <div><span className="stat-label">Upcoming</span><strong>{isLoading ? '…' : counts.booked}</strong><small>Awaiting check-in</small></div>
        </article>
        <article className="room-stat-card">
          <span className="stat-icon stat-icon-sage"><span className="reservation-status-dot checked-in-dot" /></span>
          <div><span className="stat-label">Currently checked in</span><strong>{isLoading ? '…' : counts.checkedIn}</strong><small>Guests staying now</small></div>
        </article>
        <article className="room-stat-card reservation-hint-card">
          <div><span className="stat-label">Front desk</span><strong>Arrivals &amp; departures</strong><small>Check guests in or out from any reservation.</small></div>
        </article>
      </div>

      <section className="rooms-panel" aria-labelledby="reservation-list-title">
        <div className="rooms-panel-heading">
          <div>
            <h2 id="reservation-list-title">All reservations</h2>
            <p>Guest details, stay dates, and check-in status.</p>
          </div>
          <button className="refresh-button" type="button" onClick={refreshBookings} disabled={isLoading || isRefreshing} aria-label="Refresh reservations">
            <svg viewBox="0 0 20 20" fill="none" aria-hidden="true">
              <path d="M16.4 8A6.5 6.5 0 0 0 5 5.2L3.5 7M3.5 7V3.7M3.5 7h3.3M3.6 12a6.5 6.5 0 0 0 11.4 2.8l1.5-1.8m0 0v3.3m0-3.3h-3.3" />
            </svg>
          </button>
        </div>

        <div className="room-toolbar">
          <div className="room-filters" role="group" aria-label="Filter reservations by status">
            {bookingStatuses.map((status) => (
              <button
                className={activeFilter === status ? 'room-filter active' : 'room-filter'}
                key={status}
                type="button"
                onClick={() => setActiveFilter(status)}
                aria-pressed={activeFilter === status}
              >
                {status}
                {status === 'All reservations' && <span>{isLoading ? '…' : counts.total}</span>}
              </button>
            ))}
          </div>
          <label className="room-search">
            <svg viewBox="0 0 24 24" fill="none" aria-hidden="true"><circle cx="10.8" cy="10.8" r="6.3" /><path d="m16 16 4.2 4.2" /></svg>
            <span className="sr-only">Search reservations</span>
            <input
              ref={searchInputRef}
              type="search"
              placeholder="Search guest…"
              value={search}
              onChange={(event) => setSearch(event.target.value)}
            />
            <kbd>/</kbd>
          </label>
        </div>

        {isRefreshing && <p className="refreshing-note" role="status">Refreshing reservations…</p>}
        {actionError && <p className="reservation-action-error" role="alert">{actionError}</p>}

        {loadError ? (
          <div className="room-message room-error" role="alert">
            <span>{loadError}</span>
            <button type="button" onClick={refreshBookings}>Try again</button>
          </div>
        ) : isLoading ? (
          <div className="room-message" role="status"><span className="dashboard-spinner" aria-hidden="true" />Loading reservations…</div>
        ) : filteredBookings.length === 0 ? (
          <div className="room-empty-state">
            <span className="empty-bed-icon"><svg viewBox="0 0 24 24" fill="none" aria-hidden="true"><path d="M4 5h16v15H4zM8 3v4m8-4v4M4 10h16" /></svg></span>
            <h3>{bookings.length === 0 ? 'No reservations yet' : 'No reservations match your search'}</h3>
            <p>{bookings.length === 0
              ? 'Create a booking to keep a guest’s stay and front-desk status in one place.'
              : 'Try a different search or reservation status.'}</p>
            {bookings.length === 0 && rooms.length > 0 && (
              <button className="add-room-button empty-add-button" type="button" onClick={openBookingForm}>
                <svg viewBox="0 0 24 24" fill="none" aria-hidden="true"><path d="M12 5v14M5 12h14" /></svg>
                Create the first booking
              </button>
            )}
          </div>
        ) : (
          <div className="room-table-wrap">
            <table className="room-table reservation-table">
              <thead>
                <tr>
                  <th scope="col">GUEST</th>
                  <th scope="col">ROOM</th>
                  <th scope="col">STAY</th>
                  <th scope="col">GUESTS</th>
                  <th scope="col">TOTAL</th>
                  <th scope="col">STATUS</th>
                  <th scope="col"><span className="sr-only">Actions</span></th>
                </tr>
              </thead>
              <tbody>
                {filteredBookings.map((booking) => {
                  const nights = getNightCount(booking.checkInDate, booking.checkOutDate)
                  const isPending = pendingBookingId === booking.id
                  return (
                    <tr key={booking.id}>
                      <td data-label="Guest">
                        <span className="booking-guest-name">{booking.guestName}</span>
                        <span className="booking-guest-contact">{booking.guestEmail || booking.guestPhone || 'Guest'}</span>
                      </td>
                      <td data-label="Room"><span className="room-number">{booking.roomNumber}</span><span className="booking-room-type">{booking.roomType}</span></td>
                      <td data-label="Stay">
                        <span className="booking-dates">{formatDate(booking.checkInDate, locale)} – {formatDate(booking.checkOutDate, locale)}</span>
                        <span className="booking-nights">{nights} {nights === 1 ? 'night' : 'nights'}</span>
                      </td>
                      <td data-label="Guests"><span className="guest-count">{booking.guestCount}</span></td>
                      <td data-label="Total"><span className="room-rate">{formatRate(booking.nightlyRate * nights)}</span></td>
                      <td data-label="Status">
                        <span className={`room-status status-${booking.status.toLowerCase()}`}><i />{booking.status}</span>
                        {booking.checkedInAt && <span className="booking-event-time">In {formatTimestamp(booking.checkedInAt, locale)}</span>}
                        {booking.checkedOutAt && <span className="booking-event-time">Out {formatTimestamp(booking.checkedOutAt, locale)}</span>}
                      </td>
                      <td data-label="Actions">
                        {booking.status === 'Booked' && (
                          <div className="booking-actions">
                            <button type="button" onClick={() => requestStatusChange(booking, 'Checked-in')} disabled={isPending}>
                              {isPending ? 'Saving…' : 'Check in'}
                            </button>
                            <button type="button" className="booking-cancel-action" onClick={() => requestStatusChange(booking, 'Cancelled')} disabled={isPending}>
                              Cancel
                            </button>
                          </div>
                        )}
                        {booking.status === 'Checked-in' && (
                          <button className="booking-primary-action" type="button" onClick={() => requestStatusChange(booking, 'Checked-out')} disabled={isPending}>
                            {isPending ? 'Saving…' : 'Check out'}
                          </button>
                        )}
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
            <div className="room-table-footer">Showing <strong>{filteredBookings.length}</strong> of <strong>{bookings.length}</strong> reservations</div>
          </div>
        )}
      </section>

      <p className="dashboard-footnote">Reservation dates are managed per room. Cancelled reservations release those dates.</p>

      {isBookingOpen && (
        <div className="room-modal-backdrop" onMouseDown={(event) => {
          if (event.target === event.currentTarget && !isSavingBooking) setIsBookingOpen(false)
        }}>
          <section ref={bookingDialogRef} className="room-modal reservation-modal" role="dialog" aria-modal="true" aria-labelledby="new-booking-title">
            <button className="modal-close" type="button" onClick={() => setIsBookingOpen(false)} disabled={isSavingBooking} aria-label="Close dialog">×</button>
            <p className="dashboard-eyebrow">GUEST STAY</p>
            <h2 id="new-booking-title">New booking</h2>
            <p className="modal-description">Choose a room and add the guest’s stay details.</p>
            <form className="room-form" onSubmit={handleCreateBooking}>
              <label htmlFor="booking-room">Room</label>
              <select id="booking-room" value={bookingForm.roomId} onChange={(event) => {
                const nextRoom = rooms.find((room) => room.id === event.target.value)
                setBookingForm((current) => ({
                  ...current,
                  roomId: event.target.value,
                  guestCount: String(Math.min(Number(current.guestCount), nextRoom?.capacity || 1)),
                }))
                setFormError('')
              }} required>
                <option value="" disabled>Select a room</option>
                {rooms.map((room) => (
                  <option key={room.id} value={room.id} disabled={['Cleaning', 'Maintenance'].includes(room.status)}>
                    Room {room.roomNumber} · {room.roomType} · up to {room.capacity} guests
                  </option>
                ))}
              </select>

              <label htmlFor="booking-guest-name">Guest name</label>
              <input autoFocus id="booking-guest-name" maxLength="120" value={bookingForm.guestName} onChange={updateBookingForm('guestName')} required />
              <div className="room-form-row">
                <div>
                  <label htmlFor="booking-email">Email <span>(email or phone required)</span></label>
                  <input id="booking-email" type="email" maxLength="254" value={bookingForm.guestEmail} onChange={updateBookingForm('guestEmail')} />
                </div>
                <div>
                  <label htmlFor="booking-phone">Phone <span>(email or phone required)</span></label>
                  <input id="booking-phone" type="tel" autoComplete="tel" pattern="[+()\-\s0-9]{7,20}" maxLength="32" value={bookingForm.guestPhone} onChange={updateBookingForm('guestPhone')} />
                </div>
              </div>
              <div className="room-form-row booking-date-row">
                <div>
                  <label htmlFor="booking-check-in">Arrival</label>
                  <input
                    id="booking-check-in"
                    type="date"
                    value={bookingForm.checkInDate}
                    onChange={updateBookingForm('checkInDate')}
                    aria-invalid={Boolean(formError)}
                    aria-describedby={formError ? 'booking-form-error' : undefined}
                    required
                  />
                </div>
                <div>
                  <label htmlFor="booking-check-out">Departure</label>
                  <input
                    id="booking-check-out"
                    type="date"
                    value={bookingForm.checkOutDate}
                    onChange={updateBookingForm('checkOutDate')}
                    aria-invalid={Boolean(formError)}
                    aria-describedby={formError ? 'booking-form-error' : undefined}
                    required
                  />
                </div>
              </div>
              <div className="room-form-row booking-form-bottom">
                <div>
                  <label htmlFor="booking-guests">Guests</label>
                  <input
                    id="booking-guests"
                    type="number"
                    min="1"
                    max={selectedRoom?.capacity || 12}
                    step="1"
                    value={bookingForm.guestCount}
                    onChange={updateBookingForm('guestCount')}
                    required
                  />
                </div>
                <p className="booking-total">{formatRate(bookingTotal)}<small> estimated total</small></p>
              </div>
              {formError && <p className="form-error" id="booking-form-error" role="alert">{formError}</p>}
              <div className="room-form-actions">
                <button className="cancel-room-button" type="button" onClick={() => setIsBookingOpen(false)} disabled={isSavingBooking}>Cancel</button>
                <button className="add-room-button" type="submit" disabled={isSavingBooking || rooms.length === 0}>
                  {isSavingBooking ? 'Saving…' : 'Create booking'}
                </button>
              </div>
            </form>
          </section>
        </div>
      )}
      {pendingConfirmation && (
        <ConfirmDialog
          title={pendingConfirmation.title}
          message={pendingConfirmation.message}
          confirmLabel={pendingConfirmation.confirmLabel}
          cancelLabel={pendingConfirmation.cancelLabel}
          destructive={pendingConfirmation.destructive}
          pending={pendingBookingId === pendingConfirmation.booking.id}
          onConfirm={() => handleStatusChange(pendingConfirmation.booking, pendingConfirmation.status)}
          onCancel={() => setPendingConfirmation(null)}
        />
      )}
      {toastElement}
    </div>
  )
}

export default ReservationManager
