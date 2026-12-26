const fs = require('node:fs/promises')
const path = require('node:path')
require('dotenv').config({ path: path.join(__dirname, '.env') })

const express = require('express')
const { getAuth } = require('firebase-admin/auth')
const { getApp, getApps, initializeApp } = require('firebase-admin/app')
const { Pool } = require('pg')

const port = Number(process.env.PORT) || 3000
const projectId = process.env.FIREBASE_PROJECT_ID
const allowedFrontendOrigins = new Set(
  (process.env.FRONTEND_ORIGINS || 'http://localhost:5173')
    .split(',')
    .map((origin) => origin.trim())
    .filter(Boolean),
)

if (!process.env.DATABASE_URL) {
  throw new Error('DATABASE_URL is required. Configure backend/.env for local PostgreSQL.')
}

if (!projectId) {
  throw new Error('FIREBASE_PROJECT_ID is required to verify Firebase Auth tokens.')
}

const firebaseApp = getApps().length > 0
  ? getApp()
  : initializeApp({ projectId })
const firebaseAuth = getAuth(firebaseApp)
const pool = new Pool({ connectionString: process.env.DATABASE_URL })
const app = express()

class HttpError extends Error {
  constructor(status, message) {
    super(message)
    this.status = status
  }
}

app.use((req, res, next) => {
  const origin = req.get('origin')
  if (origin) {
    res.vary('Origin')
    if (allowedFrontendOrigins.has(origin)) {
      res.set('Access-Control-Allow-Origin', origin)
      res.set('Access-Control-Allow-Methods', 'GET, POST, PUT, PATCH, DELETE, OPTIONS')
      res.set('Access-Control-Allow-Headers', 'Authorization, Content-Type')
    }
  }

  if (req.method === 'OPTIONS') {
    res.sendStatus(origin && allowedFrontendOrigins.has(origin) ? 204 : 403)
    return
  }

  next()
})

app.use(express.json({ limit: '16kb' }))

async function requireFirebaseUser(req, res, next) {
  const authorization = req.get('authorization') || ''
  const match = authorization.match(/^Bearer\s+(.+)$/i)
  if (!match) {
    res.status(401).json({ error: 'Sign in to continue.' })
    return
  }

  try {
    const decodedToken = await firebaseAuth.verifyIdToken(match[1])
    if (typeof decodedToken.email !== 'string' || !decodedToken.email) {
      res.status(401).json({ error: 'A Firebase email account is required.' })
      return
    }

    req.firebaseUser = decodedToken
    next()
  } catch (error) {
    const invalidTokenCodes = new Set([
      'auth/argument-error',
      'auth/id-token-expired',
      'auth/invalid-id-token',
      'auth/user-disabled',
    ])

    if (invalidTokenCodes.has(error.code)) {
      res.status(401).json({ error: 'Your sign-in is invalid or has expired. Sign in again.' })
      return
    }

    console.error('Firebase ID token verification failed:', error)
    res.status(503).json({ error: 'Sign-in verification is temporarily unavailable.' })
  }
}

// Activity logging must never break the action it describes. Inside a
// transaction a failed INSERT would abort the whole transaction, so the
// insert runs under a savepoint that can be rolled back on its own.
//
// Callers pass either a transaction client (already inside BEGIN) or the
// pool. The pool path must NOT issue SAVEPOINT/INSERT/RELEASE through
// pool.query: each pool.query may run on a different pooled connection
// (and through a transaction-mode pooler such as Neon's, statements are
// not pinned to one session at all), so the savepoint statements land
// outside any transaction and the insert can be lost or rolled back
// silently — observed in production, where pool-path entries
// (auth.sign_in, admin.analytics_viewed) stopped appearing in the feed
// while transaction-client entries kept working. For the pool, check
// out one dedicated client and run BEGIN/savepoint/insert/COMMIT on it.
async function insertActivityLog(queryable, actorUid, action, entityType, entityId = null, details = {}) {
  const insertSql = `INSERT INTO public.activity_logs (
        actor_uid, action, entity_type, entity_id, details
      ) VALUES ($1, $2, $3, $4, $5::jsonb)`
  const insertParams = [actorUid, action, entityType, entityId, JSON.stringify(details)]

  const logFailure = (error) => {
    const context = [
      error.code ? `code=${error.code}` : null,
      error.constraint ? `constraint=${error.constraint}` : null,
      error.column ? `column=${error.column}` : null,
      error.detail ? `detail=${error.detail}` : null,
    ].filter(Boolean).join(' ')
    console.error(
      `Could not write activity log (${action}): ${error.message}${context ? ` [${context}]` : ''}`,
    )
  }

  // pg Pool exposes connect(); a checked-out client does not.
  if (typeof queryable.connect === 'function') {
    let client
    try {
      client = await queryable.connect()
      await client.query('BEGIN')
      await client.query('SAVEPOINT activity_log')
      await client.query(insertSql, insertParams)
      await client.query('RELEASE SAVEPOINT activity_log')
      await client.query('COMMIT')
    } catch (error) {
      if (client) {
        try {
          await client.query('ROLLBACK')
        } catch {
          // Connection may already be broken; release below destroys it
          // if needed. The original error is the one worth logging.
        }
      }
      logFailure(error)
    } finally {
      client?.release()
    }
    return
  }

  try {
    await queryable.query('SAVEPOINT activity_log')
    await queryable.query(insertSql, insertParams)
    await queryable.query('RELEASE SAVEPOINT activity_log')
  } catch (error) {
    try {
      await queryable.query('ROLLBACK TO SAVEPOINT activity_log')
      await queryable.query('RELEASE SAVEPOINT activity_log')
    } catch {
      // Savepoint may not exist if SAVEPOINT itself failed; the caller's
      // transaction state is then unchanged and still usable.
    }
    logFailure(error)
  }
}

// ---------------------------------------------------------------------------
// Admin analytics (owner-only, across all users and hotels)
//
// Access is controlled server-side by the ADMIN_EMAILS environment variable:
// a comma-separated list of email addresses allowed to view analytics. The
// check runs against the email on the verified Firebase ID token. When
// ADMIN_EMAILS is unset or empty, every request is denied (default deny), so
// all-user data can never leak to a normal signed-in user.
// ---------------------------------------------------------------------------

function getAdminEmails() {
  return new Set(
    (process.env.ADMIN_EMAILS || '')
      .split(',')
      .map((email) => email.trim().toLowerCase())
      .filter(Boolean),
  )
}

function requireAdmin(req, res, next) {
  const adminEmails = getAdminEmails()
  if (adminEmails.size === 0) {
    res.status(403).json({
      error: 'Admin analytics is not configured yet. Set ADMIN_EMAILS on the backend service to enable it.',
      code: 'admin_not_configured',
    })
    return
  }

  const email = (req.firebaseUser?.email || '').trim().toLowerCase()
  if (!adminEmails.has(email)) {
    res.status(403).json({
      error: 'Admin access only. This page is restricted to the Roomchart owner.',
      code: 'admin_only',
    })
    return
  }

  next()
}

app.get('/api/admin/me', requireFirebaseUser, requireAdmin, (req, res) => {
  res.json({ admin: true, email: req.firebaseUser.email })
})

// Revenue counts every non-cancelled booking at its booked nightly rate
// multiplied by the number of nights. Cancelled bookings earn nothing.
const bookingRevenueSql = `CASE
  WHEN booking.status = 'Cancelled' THEN 0
  ELSE booking.nightly_rate * EXTRACT(DAY FROM (booking.check_out_date::timestamp - booking.check_in_date::timestamp))
END`

// Day boundaries follow India time, where Roomchart's hotels operate.
const istDateSql = (column) => `(${column} AT TIME ZONE 'Asia/Kolkata')::date`
const istTodaySql = `(NOW() AT TIME ZONE 'Asia/Kolkata')::date`

function describeActivity(row) {
  const actor = row.actor_name || row.actor_email || 'A user'
  const hotel = row.hotel_name ? ` at ${row.hotel_name}` : ''
  const details = row.details || {}
  switch (row.action) {
    case 'auth.sign_up': return `${actor} created an account`
    case 'auth.sign_in': return `${actor} signed in`
    case 'auth.sign_out': return `${actor} signed out`
    case 'admin.analytics_viewed': return `${actor} viewed analytics`
    case 'profile.created': return `${actor} set up their profile`
    case 'profile.updated': return `${actor} updated their profile`
    case 'profile.saved': return `${actor} saved their profile`
    case 'hotel.created': return `${actor} added ${row.entity_hotel_name || 'a hotel'}${row.hotel_city ? ` (${row.hotel_city})` : ''}`
    case 'hotel.updated': return `${actor} updated ${row.entity_hotel_name || 'hotel'} details`
    case 'room.created': return `${actor} added room ${details.roomNumber || row.room_number || ''}${hotel}`.trim()
    case 'room.updated': return `${actor} edited room ${details.roomNumber || row.room_number || ''}${hotel}`.trim()
    case 'room.deleted': return `${actor} deleted room ${details.roomNumber || ''}${hotel}`.trim()
    case 'room.status_changed': return `Room ${details.roomNumber || row.room_number || ''}${hotel} marked ${details.to || 'updated'}`.trim()
    case 'booking.created': return `New booking${row.guest_name || details.guestName ? ` for ${row.guest_name || details.guestName}` : ''}${row.room_number || details.roomNumber ? ` in room ${row.room_number || details.roomNumber}` : ''}${hotel}`
    case 'booking.status_changed': {
      const verb = details.to === 'Checked-in' ? 'checked in'
        : details.to === 'Checked-out' ? 'checked out'
          : details.to === 'Cancelled' ? 'cancelled' : 'updated'
      return `Booking${row.guest_name || details.guestName ? ` for ${row.guest_name || details.guestName}` : ''}${row.room_number || details.roomNumber ? ` (room ${row.room_number || details.roomNumber})` : ''}${hotel} ${verb}`
    }
    default: return `${actor} — ${row.action.replace(/[._]/g, ' ')}`
  }
}

app.get('/api/admin/analytics', requireFirebaseUser, requireAdmin, async (req, res) => {
  const days = [7, 30, 90].includes(Number(req.query.days)) ? Number(req.query.days) : 30
  const limit = Math.min(100, Math.max(1, Number(req.query.limit) || 50))

  try {
    // Record the analytics view itself before reading the feed, so the
    // newest entry is always current. Sign-in logging races this fetch
    // (the auth-state listener mounts the page while the sign-in activity
    // POST is still in flight, and a restored session logs no sign-in at
    // all), which left the feed looking hours stale. Deduped to one entry
    // per admin per 5 minutes so range switches and refreshes don't spam
    // the feed. Logging failure must never block analytics.
    try {
      const recentView = await pool.query(
        `SELECT 1 FROM public.activity_logs
          WHERE actor_uid = $1 AND action = 'admin.analytics_viewed'
            AND created_at > NOW() - INTERVAL '5 minutes'
          LIMIT 1`,
        [req.firebaseUser.uid],
      )
      if (recentView.rows.length === 0) {
        await insertActivityLog(pool, req.firebaseUser.uid, 'admin.analytics_viewed', 'account')
      }
    } catch (logError) {
      console.error(
        `Could not log analytics view: ${logError.message}${logError.code ? ` [code=${logError.code}]` : ''}`,
      )
    }

    const [
      totalsResult,
      growthResult,
      seriesResult,
      roomStatusResult,
      bookingStatusResult,
      topHotelsResult,
      recentUsersResult,
      activityResult,
    ] = await Promise.all([
      pool.query(
        `SELECT
           (SELECT COUNT(*)::int FROM public.admin_users) AS users,
           (SELECT COUNT(*)::int FROM public.hotels) AS hotels,
           (SELECT COUNT(*)::int FROM public.rooms) AS rooms,
           (SELECT COUNT(*)::int FROM public.bookings) AS bookings,
           (SELECT COUNT(*)::int FROM public.bookings WHERE status = 'Cancelled') AS cancellations,
           (SELECT COUNT(*)::int FROM public.bookings WHERE status = 'Checked-in') AS in_house,
           (SELECT COALESCE(SUM(${bookingRevenueSql}), 0) FROM public.bookings AS booking) AS revenue`,
      ),
      pool.query(
        `SELECT
           COUNT(*) FILTER (WHERE ${istDateSql('created_at')} = ${istTodaySql})::int AS users_today,
           COUNT(*) FILTER (WHERE ${istDateSql('created_at')} > ${istTodaySql} - 7)::int AS users_7d,
           COUNT(*) FILTER (WHERE ${istDateSql('created_at')} > ${istTodaySql} - 30)::int AS users_30d
         FROM public.admin_users`,
      ),
      pool.query(
        `SELECT
           day::date::text AS date,
           (SELECT COUNT(*)::int FROM public.admin_users
             WHERE ${istDateSql('created_at')} = day::date) AS signups,
           (SELECT COUNT(*)::int FROM public.hotels
             WHERE ${istDateSql('created_at')} = day::date) AS hotels,
           (SELECT COUNT(*)::int FROM public.bookings AS booking
             WHERE ${istDateSql('booking.created_at')} = day::date) AS bookings,
           (SELECT COALESCE(SUM(${bookingRevenueSql}), 0) FROM public.bookings AS booking
             WHERE ${istDateSql('booking.created_at')} = day::date) AS revenue
         FROM generate_series(
           ${istTodaySql} - ($1::int - 1),
           ${istTodaySql},
           INTERVAL '1 day'
         ) AS day
         ORDER BY day`,
        [days],
      ),
      pool.query(
        `SELECT status, COUNT(*)::int AS count
         FROM public.rooms GROUP BY status ORDER BY count DESC`,
      ),
      pool.query(
        `SELECT status, COUNT(*)::int AS count
         FROM public.bookings GROUP BY status ORDER BY count DESC`,
      ),
      pool.query(
        `SELECT
           hotel.id::text AS id,
           hotel.name,
           hotel.city,
           owner.full_name AS owner_name,
           owner.email AS owner_email,
           (SELECT COUNT(*)::int FROM public.rooms WHERE hotel_id = hotel.id) AS rooms,
           COUNT(booking.id)::int AS bookings,
           COALESCE(SUM(${bookingRevenueSql}), 0) AS revenue
         FROM public.hotels AS hotel
         JOIN public.admin_users AS owner ON owner.firebase_uid = hotel.owner_uid
         LEFT JOIN public.bookings AS booking ON booking.hotel_id = hotel.id
         GROUP BY hotel.id, hotel.name, hotel.city, owner.full_name, owner.email
         ORDER BY bookings DESC, revenue DESC
         LIMIT 10`,
      ),
      pool.query(
        `SELECT
           admin.full_name,
           admin.email,
           admin.role,
           admin.created_at AS joined_at,
           hotel.name AS hotel_name,
           hotel.city AS hotel_city,
           (SELECT COUNT(*)::int FROM public.rooms WHERE hotel_id = hotel.id) AS rooms,
           (SELECT COUNT(*)::int FROM public.bookings WHERE hotel_id = hotel.id) AS bookings
         FROM public.admin_users AS admin
         LEFT JOIN public.hotels AS hotel ON hotel.id = admin.primary_hotel_id
         ORDER BY admin.created_at DESC
         LIMIT 50`,
      ),
      pool.query(
        `SELECT
           log.id::text,
           log.action,
           log.entity_type,
           log.details,
           log.created_at,
           actor.full_name AS actor_name,
           actor.email AS actor_email,
           primary_hotel.name AS hotel_name,
           entity_hotel.name AS entity_hotel_name,
           entity_hotel.city AS hotel_city,
           room.room_number,
           booking.guest_name
         FROM public.activity_logs AS log
         LEFT JOIN public.admin_users AS actor ON actor.firebase_uid = log.actor_uid
         LEFT JOIN public.hotels AS primary_hotel ON primary_hotel.id = actor.primary_hotel_id
         LEFT JOIN public.hotels AS entity_hotel
           ON log.entity_type = 'hotel' AND entity_hotel.id::text = log.entity_id
         LEFT JOIN public.rooms AS room
           ON log.entity_type = 'room' AND room.id::text = log.entity_id
         LEFT JOIN public.bookings AS booking
           ON log.entity_type = 'booking' AND booking.id::text = log.entity_id
         ORDER BY log.created_at DESC
         LIMIT $1`,
        [limit],
      ),
    ])

    const [hotelGrowth, bookingGrowth] = await Promise.all([
      pool.query(
        `SELECT
           COUNT(*) FILTER (WHERE ${istDateSql('created_at')} = ${istTodaySql})::int AS today,
           COUNT(*) FILTER (WHERE ${istDateSql('created_at')} > ${istTodaySql} - 7)::int AS last7,
           COUNT(*) FILTER (WHERE ${istDateSql('created_at')} > ${istTodaySql} - 30)::int AS last30
         FROM public.hotels`,
      ),
      pool.query(
        `SELECT
           COUNT(*) FILTER (WHERE ${istDateSql('created_at')} = ${istTodaySql})::int AS today,
           COUNT(*) FILTER (WHERE ${istDateSql('created_at')} > ${istTodaySql} - 7)::int AS last7,
           COUNT(*) FILTER (WHERE ${istDateSql('created_at')} > ${istTodaySql} - 30)::int AS last30
         FROM public.bookings`,
      ),
    ])

    const totals = totalsResult.rows[0]
    const userGrowth = growthResult.rows[0]

    let activity = activityResult.rows.map((row) => ({
      id: row.id,
      action: row.action,
      summary: describeActivity(row),
      actorName: row.actor_name || null,
      actorEmail: row.actor_email || null,
      hotelName: row.hotel_name || row.entity_hotel_name || null,
      createdAt: row.created_at,
    }))

    // Before activity logging existed (or on a fresh install) the feed would
    // be blank, so derive it from the newest bookings, hotels and users.
    if (activity.length === 0) {
      const derived = await pool.query(
        `(SELECT booking.id::text, 'booking.created' AS action,
            'New booking for ' || booking.guest_name || ' in room ' || room.room_number
              || ' at ' || hotel.name AS summary,
            owner.full_name AS actor_name, owner.email AS actor_email,
            hotel.name AS hotel_name, booking.created_at
          FROM public.bookings AS booking
          JOIN public.rooms AS room ON room.id = booking.room_id
          JOIN public.hotels AS hotel ON hotel.id = booking.hotel_id
          JOIN public.admin_users AS owner ON owner.firebase_uid = hotel.owner_uid)
         UNION ALL
         (SELECT hotel.id::text, 'hotel.created',
            owner.full_name || ' added ' || hotel.name || ' (' || hotel.city || ')',
            owner.full_name, owner.email, hotel.name, hotel.created_at
          FROM public.hotels AS hotel
          JOIN public.admin_users AS owner ON owner.firebase_uid = hotel.owner_uid)
         UNION ALL
         (SELECT admin.firebase_uid, 'profile.created',
            admin.full_name || ' joined Roomchart',
            admin.full_name, admin.email, NULL, admin.created_at
          FROM public.admin_users AS admin)
         ORDER BY created_at DESC
         LIMIT $1`,
        [limit],
      )
      activity = derived.rows.map((row) => ({
        id: row.id,
        action: row.action,
        summary: row.summary,
        actorName: row.actor_name || null,
        actorEmail: row.actor_email || null,
        hotelName: row.hotel_name || null,
        createdAt: row.created_at,
      }))
    }

    res.json({
      generatedAt: new Date().toISOString(),
      days,
      totals: {
        users: totals.users,
        hotels: totals.hotels,
        rooms: totals.rooms,
        bookings: totals.bookings,
        cancellations: totals.cancellations,
        inHouse: totals.in_house,
        revenue: Number(totals.revenue),
      },
      growth: {
        users: { today: userGrowth.users_today, last7: userGrowth.users_7d, last30: userGrowth.users_30d },
        hotels: hotelGrowth.rows[0],
        bookings: bookingGrowth.rows[0],
      },
      series: seriesResult.rows.map((row) => ({
        date: row.date,
        signups: row.signups,
        hotels: row.hotels,
        bookings: row.bookings,
        revenue: Number(row.revenue),
      })),
      roomStatus: roomStatusResult.rows,
      bookingStatus: bookingStatusResult.rows,
      topHotels: topHotelsResult.rows.map((row) => ({
        id: row.id,
        name: row.name,
        city: row.city,
        ownerName: row.owner_name,
        ownerEmail: row.owner_email,
        rooms: row.rooms,
        bookings: row.bookings,
        revenue: Number(row.revenue),
      })),
      recentUsers: recentUsersResult.rows.map((row) => ({
        fullName: row.full_name,
        email: row.email,
        role: row.role,
        joinedAt: row.joined_at,
        hotelName: row.hotel_name,
        hotelCity: row.hotel_city,
        rooms: row.rooms,
        bookings: row.bookings,
      })),
      activity,
    })
  } catch (error) {
    console.error('Could not load admin analytics:', error)
    res.status(500).json({ error: 'Could not load analytics. Please try again.' })
  }
})

app.post('/api/activity', requireFirebaseUser, async (req, res) => {
  const allowedAuthActions = ['auth.sign_in', 'auth.sign_up', 'auth.sign_out']
  const action = req.body?.action

  if (!allowedAuthActions.includes(action)) {
    res.status(400).json({ error: 'Choose a valid authentication activity.' })
    return
  }

  try {
    await insertActivityLog(pool, req.firebaseUser.uid, action, 'account')
    res.status(201).json({ logged: true })
  } catch (error) {
    console.error('Could not write authentication activity log:', error)
    res.status(500).json({ error: 'Could not record this activity.' })
  }
})

function readString(value, maxLength) {
  return typeof value === 'string' && value.trim().length <= maxLength
    ? value.trim()
    : null
}

function mapHotel(row) {
  if (!row?.hotel_id) return null

  return {
    id: row.hotel_id,
    name: row.hotel_name,
    propertyType: row.property_type,
    address: {
      street: row.street_address,
      city: row.city,
      region: row.region,
      postalCode: row.postal_code,
      country: row.country,
    },
  }
}

function mapRoom(row) {
  return {
    id: row.id,
    roomNumber: row.room_number,
    roomType: row.room_type,
    capacity: row.capacity,
    nightlyRate: Number(row.nightly_rate),
    status: row.status,
  }
}

const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
const allowedRoomTypes = ['Standard', 'Deluxe', 'Suite', 'Family']
// Statuses staff may set by hand; 'Occupied' is only set by check-in.
const allowedManualRoomStatuses = ['Available', 'Cleaning', 'Maintenance']

// Validates the editable room fields shared by create and update.
// Returns { error } or { roomNumber, roomType, capacity, nightlyRate }.
function parseRoomInput(body) {
  const roomNumber = readString(body?.roomNumber, 20)
  const roomType = readString(body?.roomType, 40)
  const capacity = body?.capacity
  const nightlyRate = body?.nightlyRate

  if (!roomNumber) return { error: 'Enter a room number.' }
  if (!allowedRoomTypes.includes(roomType)) return { error: 'Choose a valid room type.' }
  if (!Number.isInteger(capacity) || capacity < 1 || capacity > 12) {
    return { error: 'Guest capacity must be between 1 and 12.' }
  }
  if (typeof nightlyRate !== 'number' || !Number.isFinite(nightlyRate) || nightlyRate <= 0 || nightlyRate > 99999999) {
    return { error: 'Enter a valid nightly rate greater than zero.' }
  }

  return { roomNumber, roomType, capacity, nightlyRate }
}

function isDateOnly(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false
  const parsedDate = new Date(`${value}T00:00:00.000Z`)
  return !Number.isNaN(parsedDate.getTime()) && parsedDate.toISOString().slice(0, 10) === value
}

function mapBooking(row) {
  return {
    id: row.id,
    roomId: row.room_id,
    roomNumber: row.room_number,
    roomType: row.room_type,
    guestName: row.guest_name,
    guestEmail: row.guest_email || '',
    guestPhone: row.guest_phone || '',
    guestCount: row.guest_count,
    checkInDate: row.check_in_date,
    checkOutDate: row.check_out_date,
    nightlyRate: Number(row.nightly_rate),
    status: row.status,
    checkedInAt: row.checked_in_at,
    checkedOutAt: row.checked_out_at,
    createdAt: row.created_at,
  }
}

const bookingSelect = `SELECT
  booking.id::text,
  booking.room_id::text,
  room.room_number,
  room.room_type,
  booking.guest_name,
  booking.guest_email,
  booking.guest_phone,
  booking.guest_count,
  booking.check_in_date::text,
  booking.check_out_date::text,
  booking.nightly_rate,
  booking.status,
  booking.checked_in_at,
  booking.checked_out_at,
  booking.created_at
FROM public.bookings AS booking
JOIN public.rooms AS room
  ON room.id = booking.room_id
  AND room.hotel_id = booking.hotel_id`

app.get('/api/health', async (req, res) => {
  const service = 'roomchart-backend'
  const commit = process.env.RENDER_GIT_COMMIT || null
  const uptimeSeconds = Math.floor(process.uptime())
  try {
    await pool.query('SELECT 1')
    res.json({ ok: true, status: 'ok', service, commit, uptimeSeconds, database: 'connected' })
  } catch (error) {
    console.error('PostgreSQL health check failed:', error)
    res.status(503).json({ ok: false, status: 'error', service, commit, uptimeSeconds, database: 'unavailable' })
  }
})

app.get('/api/rooms', requireFirebaseUser, async (req, res) => {
  try {
    const hotelResult = await pool.query(
      `SELECT hotel.id::text AS hotel_id, hotel.name, hotel.city
       FROM public.admin_users AS admin
       JOIN public.hotels AS hotel
         ON hotel.id = admin.primary_hotel_id
         AND hotel.owner_uid = admin.firebase_uid
       WHERE admin.firebase_uid = $1`,
      [req.firebaseUser.uid],
    )
    const hotel = hotelResult.rows[0]

    if (!hotel) {
      res.status(409).json({ error: 'Save your hotel details before managing rooms.' })
      return
    }

    const roomsResult = await pool.query(
      `SELECT id::text, room_number, room_type, capacity, nightly_rate, status
       FROM public.rooms
       WHERE hotel_id = $1
       ORDER BY room_number`,
      [hotel.hotel_id],
    )

    res.json({
      hotel: { id: hotel.hotel_id, name: hotel.name, city: hotel.city },
      rooms: roomsResult.rows.map(mapRoom),
    })
  } catch (error) {
    console.error('Could not load PostgreSQL rooms:', error)
    res.status(500).json({ error: 'Could not load your rooms.' })
  }
})

app.post('/api/rooms', requireFirebaseUser, async (req, res) => {
  const parsed = parseRoomInput(req.body)
  if (parsed.error) {
    res.status(400).json({ error: parsed.error })
    return
  }
  const { roomNumber, roomType, capacity, nightlyRate } = parsed

  const client = await pool.connect()

  try {
    await client.query('BEGIN')
    const hotelResult = await client.query(
      `SELECT hotel.id::text AS hotel_id
       FROM public.admin_users AS admin
       JOIN public.hotels AS hotel
         ON hotel.id = admin.primary_hotel_id
         AND hotel.owner_uid = admin.firebase_uid
       WHERE admin.firebase_uid = $1`,
      [req.firebaseUser.uid],
    )
    const hotel = hotelResult.rows[0]

    if (!hotel) {
      throw new HttpError(409, 'Save your hotel details before adding rooms.')
    }

    const roomResult = await client.query(
      `INSERT INTO public.rooms (hotel_id, room_number, room_type, capacity, nightly_rate)
       VALUES ($1, $2, $3, $4, $5)
       RETURNING id::text, room_number, room_type, capacity, nightly_rate, status`,
      [hotel.hotel_id, roomNumber, roomType, capacity, nightlyRate],
    )

    await insertActivityLog(client, req.firebaseUser.uid, 'room.created', 'room', roomResult.rows[0].id, { roomNumber })
    await client.query('COMMIT')
    res.status(201).json({ room: mapRoom(roomResult.rows[0]) })
  } catch (error) {
    try {
      await client.query('ROLLBACK')
    } catch (rollbackError) {
      console.error('PostgreSQL room creation transaction rollback failed:', rollbackError)
    }

    if (error instanceof HttpError) {
      res.status(error.status).json({ error: error.message })
      return
    }

    if (error.code === '23505') {
      res.status(409).json({ error: 'That room number already exists in your hotel.' })
      return
    }

    console.error('Could not save PostgreSQL room:', error)
    res.status(500).json({ error: 'Could not save the room.' })
  } finally {
    client.release()
  }
})

app.patch('/api/rooms/:roomId/status', requireFirebaseUser, async (req, res) => {
  const roomId = req.params.roomId
  const status = req.body?.status
  if (!uuidPattern.test(roomId)) {
    res.status(400).json({ error: 'The room ID is invalid.' })
    return
  }

  if (!allowedManualRoomStatuses.includes(status)) {
    res.status(400).json({ error: 'Choose a valid room status.' })
    return
  }

  const client = await pool.connect()

  try {
    await client.query('BEGIN')
    const roomResult = await client.query(
      `SELECT room.id::text, room.room_number, room.status
       FROM public.rooms AS room
       JOIN public.hotels AS hotel
         ON hotel.id = room.hotel_id
       JOIN public.admin_users AS admin
         ON admin.primary_hotel_id = hotel.id
         AND admin.firebase_uid = $2
       WHERE room.id = $1
       FOR UPDATE OF room`,
      [roomId, req.firebaseUser.uid],
    )
    const room = roomResult.rows[0]

    if (!room) {
      throw new HttpError(404, 'That room could not be found for your hotel.')
    }

    if (room.status === 'Occupied') {
      throw new HttpError(409, 'A room cannot be updated while a guest is checked in.')
    }

    const activeStayResult = await client.query(
      `SELECT 1
       FROM public.bookings
       WHERE room_id = $1 AND status = 'Checked-in'
       LIMIT 1`,
      [roomId],
    )

    if (activeStayResult.rowCount > 0) {
      throw new HttpError(409, 'A room cannot be updated while a guest is checked in.')
    }

    const updatedRoomResult = await client.query(
      `UPDATE public.rooms
       SET status = $2, updated_at = NOW()
       WHERE id = $1
       RETURNING id::text, room_number, room_type, capacity, nightly_rate, status`,
      [roomId, status],
    )
    await insertActivityLog(
      client,
      req.firebaseUser.uid,
      'room.status_changed',
      'room',
      roomId,
      { roomNumber: room.room_number, from: room.status, to: status },
    )
    await client.query('COMMIT')
    res.json({ room: mapRoom(updatedRoomResult.rows[0]) })
  } catch (error) {
    try {
      await client.query('ROLLBACK')
    } catch (rollbackError) {
      console.error('PostgreSQL room status transaction rollback failed:', rollbackError)
    }

    if (error instanceof HttpError) {
      res.status(error.status).json({ error: error.message })
      return
    }

    console.error('Could not update PostgreSQL room status:', error)
    res.status(500).json({ error: 'Could not update the room status.' })
  } finally {
    client.release()
  }
})

app.put('/api/rooms/:roomId', requireFirebaseUser, async (req, res) => {
  const roomId = req.params.roomId
  const parsed = parseRoomInput(req.body)
  const requestedStatus = req.body?.status

  if (!uuidPattern.test(roomId)) {
    res.status(400).json({ error: 'The room ID is invalid.' })
    return
  }

  if (parsed.error) {
    res.status(400).json({ error: parsed.error })
    return
  }

  if (requestedStatus !== undefined && !allowedManualRoomStatuses.includes(requestedStatus)) {
    res.status(400).json({ error: 'Choose a valid room status.' })
    return
  }

  const { roomNumber, roomType, capacity, nightlyRate } = parsed
  const client = await pool.connect()

  try {
    await client.query('BEGIN')
    const roomResult = await client.query(
      `SELECT room.id::text, room.room_number, room.status
       FROM public.rooms AS room
       JOIN public.hotels AS hotel
         ON hotel.id = room.hotel_id
       JOIN public.admin_users AS admin
         ON admin.primary_hotel_id = hotel.id
         AND admin.firebase_uid = $2
       WHERE room.id = $1
       FOR UPDATE OF room`,
      [roomId, req.firebaseUser.uid],
    )
    const room = roomResult.rows[0]

    if (!room) {
      throw new HttpError(404, 'That room could not be found for your hotel.')
    }

    const nextStatus = requestedStatus ?? room.status
    if (nextStatus !== room.status) {
      if (room.status === 'Occupied') {
        throw new HttpError(409, 'A room cannot change status while a guest is checked in.')
      }

      const activeStayResult = await client.query(
        `SELECT 1
         FROM public.bookings
         WHERE room_id = $1 AND status = 'Checked-in'
         LIMIT 1`,
        [roomId],
      )
      if (activeStayResult.rowCount > 0) {
        throw new HttpError(409, 'A room cannot change status while a guest is checked in.')
      }
    }

    // Shrinking capacity must not strand an existing reservation.
    const largestPartyResult = await client.query(
      `SELECT COALESCE(MAX(guest_count), 0) AS largest_party
       FROM public.bookings
       WHERE room_id = $1 AND status IN ('Booked', 'Checked-in')`,
      [roomId],
    )
    const largestParty = Number(largestPartyResult.rows[0].largest_party)
    if (capacity < largestParty) {
      throw new HttpError(
        409,
        `Room ${room.room_number} has a reservation for ${largestParty} guests, so capacity cannot be set below ${largestParty}.`,
      )
    }

    const updatedRoomResult = await client.query(
      `UPDATE public.rooms
       SET room_number = $2, room_type = $3, capacity = $4, nightly_rate = $5,
           status = $6, updated_at = NOW()
       WHERE id = $1
       RETURNING id::text, room_number, room_type, capacity, nightly_rate, status`,
      [roomId, roomNumber, roomType, capacity, nightlyRate, nextStatus],
    )
    await insertActivityLog(
      client,
      req.firebaseUser.uid,
      'room.updated',
      'room',
      roomId,
      { roomNumber, previousRoomNumber: room.room_number },
    )
    await client.query('COMMIT')
    res.json({ room: mapRoom(updatedRoomResult.rows[0]) })
  } catch (error) {
    try {
      await client.query('ROLLBACK')
    } catch (rollbackError) {
      console.error('PostgreSQL room update transaction rollback failed:', rollbackError)
    }

    if (error instanceof HttpError) {
      res.status(error.status).json({ error: error.message })
      return
    }

    if (error.code === '23505') {
      res.status(409).json({ error: 'That room number already exists in your hotel.' })
      return
    }

    console.error('Could not update PostgreSQL room:', error)
    res.status(500).json({ error: 'Could not save the room.' })
  } finally {
    client.release()
  }
})

app.delete('/api/rooms/:roomId', requireFirebaseUser, async (req, res) => {
  const roomId = req.params.roomId

  if (!uuidPattern.test(roomId)) {
    res.status(400).json({ error: 'The room ID is invalid.' })
    return
  }

  const client = await pool.connect()

  try {
    await client.query('BEGIN')
    const roomResult = await client.query(
      `SELECT room.id::text, room.room_number, room.status
       FROM public.rooms AS room
       JOIN public.hotels AS hotel
         ON hotel.id = room.hotel_id
       JOIN public.admin_users AS admin
         ON admin.primary_hotel_id = hotel.id
         AND admin.firebase_uid = $2
       WHERE room.id = $1
       FOR UPDATE OF room`,
      [roomId, req.firebaseUser.uid],
    )
    const room = roomResult.rows[0]

    if (!room) {
      throw new HttpError(404, 'That room could not be found for your hotel.')
    }

    // Bookings reference rooms with ON DELETE CASCADE, so a hard delete
    // would silently erase reservation history. Only rooms that have never
    // been booked can be deleted; anything with reservations is kept so
    // guest history and revenue records stay intact.
    const bookingCountsResult = await client.query(
      `SELECT
         COUNT(*)::int AS total,
         COUNT(*) FILTER (
           WHERE status = 'Checked-in'
              OR (status = 'Booked' AND check_out_date > CURRENT_DATE)
         )::int AS active
       FROM public.bookings
       WHERE room_id = $1`,
      [roomId],
    )
    const { total, active } = bookingCountsResult.rows[0]

    if (active > 0) {
      throw new HttpError(
        409,
        `Room ${room.room_number} has upcoming or active reservations and cannot be deleted. Cancel them first, or mark the room as Maintenance to take it out of service.`,
      )
    }

    if (total > 0) {
      throw new HttpError(
        409,
        `Room ${room.room_number} has past reservation history and cannot be deleted, so guest records stay intact. Mark it as Maintenance to take it out of service.`,
      )
    }

    await client.query('DELETE FROM public.rooms WHERE id = $1', [roomId])
    await insertActivityLog(
      client,
      req.firebaseUser.uid,
      'room.deleted',
      'room',
      roomId,
      { roomNumber: room.room_number },
    )
    await client.query('COMMIT')
    res.json({ deleted: true, roomId })
  } catch (error) {
    try {
      await client.query('ROLLBACK')
    } catch (rollbackError) {
      console.error('PostgreSQL room deletion transaction rollback failed:', rollbackError)
    }

    if (error instanceof HttpError) {
      res.status(error.status).json({ error: error.message })
      return
    }

    console.error('Could not delete PostgreSQL room:', error)
    res.status(500).json({ error: 'Could not delete the room.' })
  } finally {
    client.release()
  }
})

app.get('/api/bookings', requireFirebaseUser, async (req, res) => {
  try {
    const result = await pool.query(
      `${bookingSelect}
       JOIN public.hotels AS hotel
         ON hotel.id = booking.hotel_id
         AND hotel.owner_uid = $1
       JOIN public.admin_users AS admin
         ON admin.firebase_uid = $1
         AND admin.primary_hotel_id = hotel.id
       ORDER BY booking.check_in_date, booking.created_at DESC`,
      [req.firebaseUser.uid],
    )

    res.json({ bookings: result.rows.map(mapBooking) })
  } catch (error) {
    console.error('Could not load PostgreSQL bookings:', error)
    res.status(500).json({ error: 'Could not load your bookings.' })
  }
})

app.post('/api/bookings', requireFirebaseUser, async (req, res) => {
  const roomId = req.body?.roomId
  const guestName = readString(req.body?.guestName, 120)
  const guestEmail = req.body?.guestEmail == null ? '' : readString(req.body.guestEmail, 254)
  const guestPhone = req.body?.guestPhone == null ? '' : readString(req.body.guestPhone, 32)
  const guestCount = req.body?.guestCount
  const checkInDate = req.body?.checkInDate
  const checkOutDate = req.body?.checkOutDate

  if (typeof roomId !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(roomId)) {
    res.status(400).json({ error: 'Choose a valid room.' })
    return
  }

  if (!guestName || guestName.length < 2) {
    res.status(400).json({ error: 'Enter the guest’s name.' })
    return
  }

  if (guestEmail === null || (guestEmail && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(guestEmail))) {
    res.status(400).json({ error: 'Enter a valid guest email address.' })
    return
  }

  if (guestPhone === null) {
    res.status(400).json({ error: 'Enter a valid guest phone number.' })
    return
  }

  if (!Number.isInteger(guestCount) || guestCount < 1 || guestCount > 12) {
    res.status(400).json({ error: 'Guest count must be between 1 and 12.' })
    return
  }

  if (!isDateOnly(checkInDate) || !isDateOnly(checkOutDate) || checkOutDate <= checkInDate) {
    res.status(400).json({ error: 'Choose valid arrival and departure dates. Departure must be after arrival.' })
    return
  }

  const client = await pool.connect()

  try {
    await client.query('BEGIN')
    const hotelResult = await client.query(
      `SELECT hotel.id::text AS hotel_id
       FROM public.admin_users AS admin
       JOIN public.hotels AS hotel
         ON hotel.id = admin.primary_hotel_id
         AND hotel.owner_uid = admin.firebase_uid
       WHERE admin.firebase_uid = $1`,
      [req.firebaseUser.uid],
    )
    const hotel = hotelResult.rows[0]

    if (!hotel) {
      throw new HttpError(409, 'Save your hotel details before creating a booking.')
    }

    const roomResult = await client.query(
      `SELECT id::text, room_number, capacity, nightly_rate, status
       FROM public.rooms
       WHERE id = $1 AND hotel_id = $2
       FOR UPDATE`,
      [roomId, hotel.hotel_id],
    )
    const room = roomResult.rows[0]

    if (!room) {
      throw new HttpError(404, 'That room could not be found in your hotel.')
    }

    if (guestCount > room.capacity) {
      throw new HttpError(400, `This room accommodates up to ${room.capacity} guests.`)
    }

    if (['Cleaning', 'Maintenance'].includes(room.status)) {
      throw new HttpError(409, 'This room is not currently available for booking.')
    }

    const overlapResult = await client.query(
      `SELECT id
       FROM public.bookings
       WHERE room_id = $1
         AND status <> 'Cancelled'
         AND COALESCE(checked_in_at::date, check_in_date) < $3::date
         AND CASE
           WHEN status = 'Checked-out' THEN checked_out_at::date
           ELSE check_out_date
         END > $2::date
       LIMIT 1`,
      [roomId, checkInDate, checkOutDate],
    )

    if (overlapResult.rowCount > 0) {
      throw new HttpError(409, 'This room already has a booking for some of those dates.')
    }

    const insertResult = await client.query(
      `INSERT INTO public.bookings (
        hotel_id, room_id, created_by_uid, guest_name, guest_email, guest_phone,
        guest_count, check_in_date, check_out_date, nightly_rate
      ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
      RETURNING id::text`,
      [
        hotel.hotel_id,
        roomId,
        req.firebaseUser.uid,
        guestName,
        guestEmail || null,
        guestPhone || null,
        guestCount,
        checkInDate,
        checkOutDate,
        room.nightly_rate,
      ],
    )
    const savedBookingResult = await client.query(
      `${bookingSelect} WHERE booking.id = $1`,
      [insertResult.rows[0].id],
    )
    await insertActivityLog(
      client,
      req.firebaseUser.uid,
      'booking.created',
      'booking',
      insertResult.rows[0].id,
      { roomId, roomNumber: room.room_number, guestName, checkInDate, checkOutDate },
    )
    await client.query('COMMIT')

    res.status(201).json({ booking: mapBooking(savedBookingResult.rows[0]) })
  } catch (error) {
    try {
      await client.query('ROLLBACK')
    } catch (rollbackError) {
      console.error('PostgreSQL booking transaction rollback failed:', rollbackError)
    }

    if (error instanceof HttpError) {
      res.status(error.status).json({ error: error.message })
      return
    }

    console.error('Could not save PostgreSQL booking:', error)
    res.status(500).json({ error: 'Could not save your booking.' })
  } finally {
    client.release()
  }
})

app.patch('/api/bookings/:bookingId/status', requireFirebaseUser, async (req, res) => {
  const bookingId = req.params.bookingId
  const nextStatus = req.body?.status
  const allowedStatuses = ['Checked-in', 'Checked-out', 'Cancelled']

  if (!uuidPattern.test(bookingId)) {
    res.status(400).json({ error: 'The booking ID is invalid.' })
    return
  }

  if (!allowedStatuses.includes(nextStatus)) {
    res.status(400).json({ error: 'Choose a valid booking status.' })
    return
  }

  const client = await pool.connect()

  try {
    await client.query('BEGIN')
    const currentResult = await client.query(
      `SELECT booking.id::text, booking.room_id::text, booking.hotel_id::text,
        booking.status, booking.guest_name, booking.guest_email, booking.guest_phone,
        booking.guest_count, booking.check_in_date::text, booking.check_out_date::text,
        booking.nightly_rate, booking.checked_in_at, booking.checked_out_at,
        booking.created_at, room.room_number, room.room_type, room.status AS room_status
       FROM public.bookings AS booking
       JOIN public.rooms AS room
         ON room.id = booking.room_id
         AND room.hotel_id = booking.hotel_id
       JOIN public.hotels AS hotel
         ON hotel.id = booking.hotel_id
         AND hotel.owner_uid = $2
       JOIN public.admin_users AS admin
         ON admin.firebase_uid = $2
         AND admin.primary_hotel_id = hotel.id
       WHERE booking.id = $1
       FOR UPDATE OF booking, room`,
      [bookingId, req.firebaseUser.uid],
    )
    const booking = currentResult.rows[0]

    if (!booking) {
      throw new HttpError(404, 'That booking could not be found for your hotel.')
    }

    if (nextStatus === 'Checked-in') {
      if (booking.status !== 'Booked') {
        throw new HttpError(409, 'Only a booked reservation can be checked in.')
      }

      if (booking.room_status !== 'Available') {
        throw new HttpError(409, 'This room is not ready for check-in.')
      }

      const currentStayResult = await client.query(
        `SELECT id
         FROM public.bookings
         WHERE room_id = $1
           AND id <> $2
           AND status = 'Booked'
           AND check_in_date <= CURRENT_DATE
           AND check_out_date > CURRENT_DATE
         LIMIT 1`,
        [booking.room_id, bookingId],
      )

      if (currentStayResult.rowCount > 0) {
        throw new HttpError(409, 'Another guest has a reservation for this room today.')
      }

      await client.query(
        `UPDATE public.bookings
         SET status = 'Checked-in', checked_in_at = NOW(), updated_at = NOW()
         WHERE id = $1`,
        [bookingId],
      )
      await client.query(
        `UPDATE public.rooms SET status = 'Occupied', updated_at = NOW()
         WHERE id = $1`,
        [booking.room_id],
      )
      await insertActivityLog(
        client,
        req.firebaseUser.uid,
        'room.status_changed',
        'room',
        booking.room_id,
        { roomNumber: booking.room_number, from: booking.room_status, to: 'Occupied' },
      )
    } else if (nextStatus === 'Checked-out') {
      if (booking.status !== 'Checked-in') {
        throw new HttpError(409, 'Check in the guest before checking them out.')
      }

      await client.query(
        `UPDATE public.bookings
         SET status = 'Checked-out', checked_out_at = NOW(), updated_at = NOW()
         WHERE id = $1`,
        [bookingId],
      )
      await client.query(
        `UPDATE public.rooms SET status = 'Cleaning', updated_at = NOW()
         WHERE id = $1`,
        [booking.room_id],
      )
      await insertActivityLog(
        client,
        req.firebaseUser.uid,
        'room.status_changed',
        'room',
        booking.room_id,
        { roomNumber: booking.room_number, from: booking.room_status, to: 'Cleaning' },
      )
    } else {
      if (booking.status !== 'Booked') {
        throw new HttpError(409, 'Only a booked reservation can be cancelled.')
      }

      await client.query(
        `UPDATE public.bookings SET status = 'Cancelled', updated_at = NOW()
         WHERE id = $1`,
        [bookingId],
      )
    }

    const savedBookingResult = await client.query(
      `${bookingSelect} WHERE booking.id = $1`,
      [bookingId],
    )
    await insertActivityLog(
      client,
      req.firebaseUser.uid,
      'booking.status_changed',
      'booking',
      bookingId,
      { from: booking.status, to: nextStatus },
    )
    await client.query('COMMIT')
    res.json({ booking: mapBooking(savedBookingResult.rows[0]) })
  } catch (error) {
    try {
      await client.query('ROLLBACK')
    } catch (rollbackError) {
      console.error('PostgreSQL booking status transaction rollback failed:', rollbackError)
    }

    if (error instanceof HttpError) {
      res.status(error.status).json({ error: error.message })
      return
    }

    console.error('Could not update PostgreSQL booking status:', error)
    res.status(500).json({ error: 'Could not update the booking status.' })
  } finally {
    client.release()
  }
})

app.get('/api/onboarding', requireFirebaseUser, async (req, res) => {
  try {
    const result = await pool.query(
      `SELECT
        admin.full_name,
        admin.email,
        admin.role,
        hotel.id::text AS hotel_id,
        hotel.name AS hotel_name,
        hotel.property_type,
        hotel.street_address,
        hotel.city,
        hotel.region,
        hotel.postal_code,
        hotel.country
      FROM public.admin_users AS admin
      LEFT JOIN public.hotels AS hotel
        ON hotel.id = admin.primary_hotel_id
        AND hotel.owner_uid = admin.firebase_uid
      WHERE admin.firebase_uid = $1`,
      [req.firebaseUser.uid],
    )
    const row = result.rows[0]

    if (!row) {
      res.json({ profile: null, hotel: null })
      return
    }

    res.json({
      profile: {
        fullName: row.full_name,
        email: row.email || '',
        role: row.role,
      },
      hotel: mapHotel(row),
    })
  } catch (error) {
    console.error('Could not load PostgreSQL onboarding data:', error)
    res.status(500).json({ error: 'Could not load your saved setup.' })
  }
})

app.get('/api/onboarding/profile', requireFirebaseUser, async (req, res) => {
  try {
    const result = await pool.query(
      `SELECT full_name, email, role
       FROM public.admin_users
       WHERE firebase_uid = $1`,
      [req.firebaseUser.uid],
    )
    const row = result.rows[0]

    res.json({
      profile: row
        ? {
          fullName: row.full_name,
          email: row.email || '',
          role: row.role,
        }
        : null,
    })
  } catch (error) {
    console.error('Could not load PostgreSQL admin profile:', error)
    res.status(500).json({ error: 'Could not load your profile.' })
  }
})

app.put('/api/onboarding/profile', requireFirebaseUser, async (req, res) => {
  const fullName = readString(req.body?.fullName, 120)
  const email = readString(req.firebaseUser.email, 254)
  const role = readString(req.body?.role, 40)
  const allowedRoles = ['Owner', 'General manager', 'Front desk manager', 'Other']

  if (!fullName || fullName.length < 2) {
    res.status(400).json({ error: 'Enter your full name.' })
    return
  }

  if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    res.status(400).json({ error: 'A valid Firebase account email is required.' })
    return
  }

  if (!allowedRoles.includes(role)) {
    res.status(400).json({ error: 'Choose a valid admin role.' })
    return
  }

  const client = await pool.connect()

  try {
    await client.query('BEGIN')
    const existingProfile = await client.query(
      'SELECT 1 FROM public.admin_users WHERE firebase_uid = $1',
      [req.firebaseUser.uid],
    )
    await client.query(
      `INSERT INTO public.admin_users (firebase_uid, full_name, email, role)
       VALUES ($1, $2, $3, $4)
       ON CONFLICT (firebase_uid) DO UPDATE SET
         full_name = EXCLUDED.full_name,
         email = EXCLUDED.email,
         role = EXCLUDED.role,
         updated_at = NOW()`,
      [
        req.firebaseUser.uid,
        fullName,
        email,
        role,
      ],
    )

    await insertActivityLog(client, req.firebaseUser.uid, existingProfile.rowCount > 0 ? 'profile.updated' : 'profile.created', 'profile')
    await client.query('COMMIT')
    res.json({
      profile: {
        fullName,
        email,
        role,
      },
    })
  } catch (error) {
    try {
      await client.query('ROLLBACK')
    } catch (rollbackError) {
      console.error('PostgreSQL profile transaction rollback failed:', rollbackError)
    }

    console.error('Could not save PostgreSQL admin profile:', error)
    res.status(500).json({ error: 'Could not save your profile.' })
  } finally {
    client.release()
  }
})

app.put('/api/onboarding/hotel', requireFirebaseUser, async (req, res) => {
  const name = readString(req.body?.name, 160)
  const propertyType = readString(req.body?.propertyType, 40)
  const street = readString(req.body?.address?.street, 240)
  const city = readString(req.body?.address?.city, 120)
  const region = readString(req.body?.address?.region || '', 120)
  const postalCode = readString(req.body?.address?.postalCode || '', 24)
  const country = readString(req.body?.address?.country, 40)
  const hotelId = req.body?.id
  const allowedPropertyTypes = ['Hotel', 'Resort', 'Guesthouse', 'Other']

  if (!name || !street || !city) {
    res.status(400).json({ error: 'Enter the hotel name, street address, and city.' })
    return
  }

  if (!allowedPropertyTypes.includes(propertyType)) {
    res.status(400).json({ error: 'Choose a valid property type.' })
    return
  }

  if (region === null || postalCode === null || !['India', 'United States'].includes(country)) {
    res.status(400).json({ error: 'Enter valid hotel address details.' })
    return
  }

  if (hotelId && !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(hotelId)) {
    res.status(400).json({ error: 'The hotel ID is invalid.' })
    return
  }

  const client = await pool.connect()

  try {
    await client.query('BEGIN')
    const adminResult = await client.query(
      'SELECT firebase_uid FROM public.admin_users WHERE firebase_uid = $1 FOR UPDATE',
      [req.firebaseUser.uid],
    )

    if (adminResult.rowCount === 0) {
      throw new HttpError(409, 'Save your admin profile before saving hotel details.')
    }

    let result
    if (hotelId) {
      result = await client.query(
        `UPDATE public.hotels SET
          name = $3,
          property_type = $4,
          street_address = $5,
          city = $6,
          region = $7,
          postal_code = $8,
          country = $9,
          updated_at = NOW()
        WHERE id = $1 AND owner_uid = $2
        RETURNING id::text`,
        [
          hotelId,
          req.firebaseUser.uid,
          name,
          propertyType,
          street,
          city,
          region,
          postalCode,
          country,
        ],
      )

      if (result.rowCount === 0) {
        throw new HttpError(404, 'That hotel could not be found for your account.')
      }
    } else {
      result = await client.query(
        `INSERT INTO public.hotels (
          owner_uid, name, property_type, street_address, city, region, postal_code, country
        ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
        RETURNING id::text`,
        [
          req.firebaseUser.uid,
          name,
          propertyType,
          street,
          city,
          region,
          postalCode,
          country,
        ],
      )
    }

    const savedHotelId = result.rows[0].id
    await client.query(
      `UPDATE public.admin_users
       SET primary_hotel_id = $2, updated_at = NOW()
       WHERE firebase_uid = $1`,
      [req.firebaseUser.uid, savedHotelId],
    )
    await insertActivityLog(
      client,
      req.firebaseUser.uid,
      hotelId ? 'hotel.updated' : 'hotel.created',
      'hotel',
      savedHotelId,
      { propertyType },
    )
    await client.query('COMMIT')

    res.json({
      hotel: {
        id: savedHotelId,
        name,
        propertyType,
        address: { street, city, region, postalCode, country },
      },
    })
  } catch (error) {
    try {
      await client.query('ROLLBACK')
    } catch (rollbackError) {
      console.error('PostgreSQL transaction rollback failed:', rollbackError)
    }

    if (error instanceof HttpError) {
      res.status(error.status).json({ error: error.message })
      return
    }

    console.error('Could not save PostgreSQL hotel details:', error)
    res.status(500).json({ error: 'Could not save your hotel details.' })
  } finally {
    client.release()
  }
})

app.use((error, req, res, next) => {
  if (error.type === 'entity.parse.failed') {
    res.status(400).json({ error: 'Request body must be valid JSON.' })
    return
  }

  console.error('Unhandled API error:', error)
  res.status(500).json({ error: 'The local API encountered an error.' })
})

async function initializeDatabase() {
  const schema = await fs.readFile(path.join(__dirname, 'sql', 'schema.sql'), 'utf8')
  await pool.query(schema)
}

async function startServer() {
  await initializeDatabase()
  app.listen(port, () => {
    console.log(`Hotel management API listening on port ${port}`)
  })
}

if (require.main === module) {
  startServer().catch((error) => {
    console.error('Could not start the hotel management API:', error)
    process.exitCode = 1
  })
}

module.exports = { app, initializeDatabase, pool }
