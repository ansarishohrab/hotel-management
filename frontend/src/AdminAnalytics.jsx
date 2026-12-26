import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { ApiError, getAdminAnalytics } from './api'
import './AdminAnalytics.css'

const inr = new Intl.NumberFormat('en-IN', {
  style: 'currency',
  currency: 'INR',
  maximumFractionDigits: 0,
})
const numberFormat = new Intl.NumberFormat('en-IN')

function formatMoney(value) {
  return inr.format(Number(value) || 0)
}

function timeAgo(value) {
  const seconds = Math.max(0, Math.floor((Date.now() - new Date(value).getTime()) / 1000))
  if (seconds < 60) return 'just now'
  const minutes = Math.floor(seconds / 60)
  if (minutes < 60) return `${minutes}m ago`
  const hours = Math.floor(minutes / 60)
  if (hours < 24) return `${hours}h ago`
  const days = Math.floor(hours / 24)
  if (days < 30) return `${days}d ago`
  return new Date(value).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' })
}

function formatDate(value) {
  if (!value) return '—'
  return new Date(value).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' })
}

function activityIcon(action) {
  if (action.startsWith('auth.')) return '◉'
  if (action.startsWith('profile.')) return '◎'
  if (action.startsWith('hotel.')) return '⌂'
  if (action.startsWith('room.')) return '▦'
  if (action === 'booking.created') return '＋'
  if (action.startsWith('booking.')) return '✓'
  return '•'
}

const metrics = [
  { key: 'signups', label: 'Signups', format: (value) => numberFormat.format(value) },
  { key: 'bookings', label: 'Bookings', format: (value) => numberFormat.format(value) },
  { key: 'revenue', label: 'Revenue', format: formatMoney },
]

function BarChart({ series, metric }) {
  const max = Math.max(1, ...series.map((point) => Number(point[metric.key]) || 0))
  const total = series.reduce((sum, point) => sum + (Number(point[metric.key]) || 0), 0)
  const labelEvery = Math.ceil(series.length / 6)

  return (
    <div className="analytics-chart">
      <div className="analytics-chart-total">
        <strong>{metric.format(total)}</strong>
        <span>{metric.label.toLowerCase()} in this period</span>
      </div>
      <div className="analytics-bars" role="img" aria-label={`${metric.label} per day chart`}>
        {series.map((point, index) => {
          const value = Number(point[metric.key]) || 0
          const height = Math.max(value > 0 ? 4 : 1.5, (value / max) * 100)
          return (
            <div className="analytics-bar-column" key={point.date}>
              <div
                className={value > 0 ? 'analytics-bar' : 'analytics-bar analytics-bar-empty'}
                style={{ height: `${height}%` }}
                title={`${formatDate(point.date)} — ${metric.format(value)}`}
              />
              <span className="analytics-bar-label">
                {index % labelEvery === 0
                  ? new Date(`${point.date}T00:00:00`).toLocaleDateString('en-IN', { day: 'numeric', month: 'short' })
                  : ''}
              </span>
            </div>
          )
        })}
      </div>
    </div>
  )
}

function Breakdown({ title, rows, emptyText }) {
  const total = rows.reduce((sum, row) => sum + row.count, 0)
  return (
    <section className="analytics-card">
      <h2>{title}</h2>
      {rows.length === 0 ? (
        <p className="analytics-empty">{emptyText}</p>
      ) : (
        <ul className="analytics-breakdown">
          {rows.map((row) => (
            <li key={row.status}>
              <span className="analytics-breakdown-label">{row.status}</span>
              <span className="analytics-breakdown-track">
                <span
                  className="analytics-breakdown-fill"
                  style={{ width: `${total ? Math.max(3, (row.count / total) * 100) : 0}%` }}
                />
              </span>
              <strong>{numberFormat.format(row.count)}</strong>
              <small>{total ? `${Math.round((row.count / total) * 100)}%` : ''}</small>
            </li>
          ))}
        </ul>
      )}
    </section>
  )
}

function Skeleton() {
  return (
    <div className="analytics-skeleton" aria-label="Loading analytics" role="status">
      <div className="analytics-kpi-grid">
        {[1, 2, 3, 4, 5, 6].map((item) => <div className="analytics-skeleton-card" key={item} />)}
      </div>
      <div className="analytics-skeleton-wide" />
      <div className="analytics-skeleton-wide" />
    </div>
  )
}

export default function AdminAnalytics({ user, onBack }) {
  const [days, setDays] = useState(30)
  const [metricKey, setMetricKey] = useState('bookings')
  const [data, setData] = useState(null)
  const [error, setError] = useState('')
  const [isForbidden, setIsForbidden] = useState(false)
  const [isLoading, setIsLoading] = useState(true)
  const [isRefreshing, setIsRefreshing] = useState(false)
  const [userSearch, setUserSearch] = useState('')
  const requestRef = useRef(0)

  const load = useCallback(async (nextDays, refreshing = false) => {
    const requestId = ++requestRef.current
    if (refreshing) setIsRefreshing(true)
    else setIsLoading(true)
    try {
      const result = await getAdminAnalytics(user, { days: nextDays, limit: 50 })
      if (requestRef.current !== requestId) return
      setData(result)
      setError('')
      setIsForbidden(false)
    } catch (loadError) {
      if (requestRef.current !== requestId) return
      if (loadError instanceof ApiError && loadError.status === 403) {
        setIsForbidden(true)
        setError(loadError.message)
        setData(null)
      } else {
        setError(loadError instanceof Error ? loadError.message : 'Could not load analytics.')
      }
    } finally {
      if (requestRef.current === requestId) {
        setIsLoading(false)
        setIsRefreshing(false)
      }
    }
  }, [user])

  useEffect(() => {
    let active = true
    const requestId = ++requestRef.current
    getAdminAnalytics(user, { days, limit: 50 })
      .then((result) => {
        if (!active || requestRef.current !== requestId) return
        setData(result)
        setError('')
        setIsForbidden(false)
      })
      .catch((loadError) => {
        if (!active || requestRef.current !== requestId) return
        if (loadError instanceof ApiError && loadError.status === 403) {
          setIsForbidden(true)
          setError(loadError.message)
          setData(null)
        } else {
          setError(loadError instanceof Error ? loadError.message : 'Could not load analytics.')
        }
      })
      .finally(() => {
        if (active && requestRef.current === requestId) setIsLoading(false)
      })
    return () => { active = false }
  }, [days, user])

  const metric = metrics.find((item) => item.key === metricKey) || metrics[1]

  const filteredUsers = useMemo(() => {
    if (!data) return []
    const query = userSearch.trim().toLowerCase()
    if (!query) return data.recentUsers
    return data.recentUsers.filter((row) => [row.fullName, row.email, row.hotelName, row.hotelCity]
      .some((value) => (value || '').toLowerCase().includes(query)))
  }, [data, userSearch])

  const kpis = data ? [
    { label: 'Users', value: numberFormat.format(data.totals.users), hint: `+${data.growth.users.last30} in 30 days` },
    { label: 'Hotels', value: numberFormat.format(data.totals.hotels), hint: `+${data.growth.hotels.last30} in 30 days` },
    { label: 'Rooms', value: numberFormat.format(data.totals.rooms), hint: 'Across all hotels' },
    { label: 'Bookings', value: numberFormat.format(data.totals.bookings), hint: `+${data.growth.bookings.last30} in 30 days` },
    { label: 'Revenue', value: formatMoney(data.totals.revenue), hint: 'Non-cancelled bookings' },
    { label: 'In house now', value: numberFormat.format(data.totals.inHouse), hint: `${numberFormat.format(data.totals.cancellations)} cancelled total` },
  ] : []

  return (
    <main className="analytics-page">
      <header className="analytics-header">
        <button className="analytics-back" type="button" onClick={onBack}>← Dashboard</button>
        <div className="analytics-heading">
          <p className="analytics-eyebrow">ROOMCHART OWNER</p>
          <h1>Analytics</h1>
          <p>Every user, hotel and booking — on one page.</p>
        </div>
        <div className="analytics-controls">
          <div className="analytics-range" role="group" aria-label="Date range">
            {[7, 30, 90].map((option) => (
              <button
                key={option}
                type="button"
                className={days === option ? 'active' : ''}
                aria-pressed={days === option}
                onClick={() => { setIsLoading(true); setDays(option) }}
              >
                {option}d
              </button>
            ))}
          </div>
          <button
            className="analytics-refresh"
            type="button"
            onClick={() => load(days, true)}
            disabled={isLoading || isRefreshing}
          >
            {isRefreshing ? 'Refreshing…' : '↻ Refresh'}
          </button>
        </div>
      </header>

      {isForbidden ? (
        <section className="analytics-restricted" role="alert">
          <span className="analytics-restricted-icon" aria-hidden="true">🔒</span>
          <h2>Admin access only</h2>
          <p>{error}</p>
          <p className="analytics-restricted-hint">
            Signed in as {user.email}. If you are the owner, add this email to
            {' '}<code>ADMIN_EMAILS</code> on the backend service and redeploy.
          </p>
          <button className="analytics-refresh" type="button" onClick={onBack}>Back to dashboard</button>
        </section>
      ) : isLoading && !data ? (
        <Skeleton />
      ) : error && !data ? (
        <section className="analytics-restricted" role="alert">
          <h2>Couldn’t load analytics</h2>
          <p>{error}</p>
          <button className="analytics-refresh" type="button" onClick={() => load(days)}>Try again</button>
        </section>
      ) : data && (
        <>
          {error && <p className="analytics-inline-error" role="alert">{error}</p>}

          <section className="analytics-kpi-grid" aria-label="Totals">
            {kpis.map((kpi) => (
              <article className="analytics-kpi" key={kpi.label}>
                <span>{kpi.label}</span>
                <strong>{kpi.value}</strong>
                <small>{kpi.hint}</small>
              </article>
            ))}
          </section>

          <section className="analytics-card analytics-growth">
            <h2>Growth</h2>
            <div className="analytics-table-wrap">
              <table className="analytics-table analytics-table--growth">
                <thead>
                  <tr><th scope="col" /><th scope="col">Today</th><th scope="col">Last 7 days</th><th scope="col">Last 30 days</th></tr>
                </thead>
                <tbody>
                  {[
                    ['New users', data.growth.users],
                    ['New hotels', data.growth.hotels],
                    ['New bookings', data.growth.bookings],
                  ].map(([label, growth]) => (
                    <tr key={label}>
                      <th scope="row">{label}</th>
                      <td>{numberFormat.format(growth.today)}</td>
                      <td>{numberFormat.format(growth.last7)}</td>
                      <td>{numberFormat.format(growth.last30)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>

          <section className="analytics-card">
            <div className="analytics-card-heading">
              <h2>Last {days} days</h2>
              <div className="analytics-range" role="group" aria-label="Chart metric">
                {metrics.map((item) => (
                  <button
                    key={item.key}
                    type="button"
                    className={metricKey === item.key ? 'active' : ''}
                    aria-pressed={metricKey === item.key}
                    onClick={() => setMetricKey(item.key)}
                  >
                    {item.label}
                  </button>
                ))}
              </div>
            </div>
            <BarChart series={data.series} metric={metric} />
          </section>

          <div className="analytics-two-col">
            <Breakdown title="Rooms by status" rows={data.roomStatus} emptyText="No rooms yet." />
            <Breakdown title="Bookings by status" rows={data.bookingStatus} emptyText="No bookings yet." />
          </div>

          <section className="analytics-card">
            <h2>Top hotels</h2>
            {data.topHotels.length === 0 ? (
              <p className="analytics-empty">No hotels yet.</p>
            ) : (
              <div className="analytics-table-wrap">
                <table className="analytics-table analytics-table--hotels">
                  <thead>
                    <tr>
                      <th scope="col">Hotel</th><th scope="col">Owner</th>
                      <th scope="col">Rooms</th><th scope="col">Bookings</th><th scope="col">Revenue</th>
                    </tr>
                  </thead>
                  <tbody>
                    {data.topHotels.map((hotel) => (
                      <tr key={hotel.id}>
                        <td><strong>{hotel.name}</strong><small>{hotel.city}</small></td>
                        <td>{hotel.ownerName}<small>{hotel.ownerEmail}</small></td>
                        <td>{numberFormat.format(hotel.rooms)}</td>
                        <td>{numberFormat.format(hotel.bookings)}</td>
                        <td>{formatMoney(hotel.revenue)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>

          <section className="analytics-card">
            <div className="analytics-card-heading">
              <h2>Recent users</h2>
              <input
                className="analytics-search"
                type="search"
                placeholder="Search name, email or hotel…"
                aria-label="Search recent users"
                value={userSearch}
                onChange={(event) => setUserSearch(event.target.value)}
              />
            </div>
            {filteredUsers.length === 0 ? (
              <p className="analytics-empty">{userSearch ? 'No users match that search.' : 'No users yet.'}</p>
            ) : (
              <div className="analytics-table-wrap">
                <table className="analytics-table analytics-table--users">
                  <thead>
                    <tr>
                      <th scope="col">User</th><th scope="col">Hotel</th>
                      <th scope="col">Rooms</th><th scope="col">Bookings</th><th scope="col">Joined</th>
                    </tr>
                  </thead>
                  <tbody>
                    {filteredUsers.map((row) => (
                      <tr key={`${row.email}-${row.joinedAt}`}>
                        <td><strong>{row.fullName}</strong><small>{row.email} · {row.role}</small></td>
                        <td>{row.hotelName || '—'}{row.hotelCity && <small>{row.hotelCity}</small>}</td>
                        <td>{numberFormat.format(row.rooms)}</td>
                        <td>{numberFormat.format(row.bookings)}</td>
                        <td>{formatDate(row.joinedAt)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>

          <section className="analytics-card">
            <h2>Recent activity</h2>
            {data.activity.length === 0 ? (
              <p className="analytics-empty">Nothing yet — activity will appear here as users sign up, add hotels and take bookings.</p>
            ) : (
              <ul className="analytics-feed">
                {data.activity.map((item) => (
                  <li key={`${item.id}-${item.createdAt}`}>
                    <span className="analytics-feed-icon" aria-hidden="true">{activityIcon(item.action)}</span>
                    <span className="analytics-feed-text">
                      {item.summary}
                      {item.actorEmail && <small>{item.actorEmail}</small>}
                    </span>
                    <time dateTime={item.createdAt} title={new Date(item.createdAt).toLocaleString('en-IN')}>
                      {timeAgo(item.createdAt)}
                    </time>
                  </li>
                ))}
              </ul>
            )}
          </section>

          <p className="analytics-footnote">
            Updated {new Date(data.generatedAt).toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit' })} ·
            Revenue counts non-cancelled bookings at booked rate × nights.
          </p>
        </>
      )}
    </main>
  )
}
