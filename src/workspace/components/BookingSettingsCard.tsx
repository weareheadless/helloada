'use client'

import { useCallback, useEffect, useState } from 'react'

/**
 * The owner's booking configuration.
 *
 * The calendar the owner reads and the availability a visitor books against
 * are one dataset, so both live here rather than in the mailbox: this surface
 * writes the same `helloada_booking_settings` and `booking_events` rows the
 * public booking endpoint reads. The tenant Worker owns that data and answers
 * `/api/workspace/booking`; this page never computes availability itself.
 */

type BookingHours = { day: number; startTime: string; endTime: string }

type BookingSettings = {
  enabled: boolean
  timeZone: string
  weeklyAvailability: BookingHours[]
  maxConcurrentAppointments: number
  minimumNoticeHours: number
  bookingWindowDays: number
  revision: number
}

type BookingType = {
  id: string
  slug: string
  name: string
  description: string
  durationMinutes: number
  enabled: boolean
  revision: number
}

type Snapshot = { settings: BookingSettings; types: BookingType[] }

const DAY_LABELS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday']

const api = (slug: string) => `/api/helloada/websites/${encodeURIComponent(slug)}/owner/workspace/booking`

async function readError(response: Response): Promise<string> {
  const body = await response.json().catch(() => ({})) as { error?: string; message?: string }
  const code = String(body.error || '')
  if (code === 'booking_settings_not_provisioned') {
    return 'Your mailbox is still being prepared, so booking settings are not available yet. Reload in a moment.'
  }
  if (code === 'booking_type_revision_conflict' || code === 'booking_settings_revision_conflict') {
    return 'Someone else changed these settings. Reload before saving.'
  }
  if (code === 'booking_type_slug_conflict') return 'A booking type already uses that name.'
  if (code === 'booking_settings_hours_invalid') return 'Each open period needs a valid start and end time.'
  if (code === 'booking_settings_timezone_invalid') return 'Choose a valid time zone for your availability.'
  if (code === 'booking_settings_type_required') return 'Add an appointment type before accepting bookings.'
  if (code === 'booking_settings_hours_too_short') return 'One open period is shorter than the appointment you offer. Extend the hours or shorten the type.'
  if (code === 'booking_settings_hours_required') return 'Add at least one open day before accepting bookings.'
  if (code === 'booking_type_values_invalid') return 'An appointment type needs a name and a duration in minutes (10–480, in steps of 5).'
  return code || body.message || `The request was refused (${response.status}).`
}

/** Turn one open period per selected day into the stored weekday rows. */
const rowsFromDay = (day: number, startTime: string, endTime: string): BookingHours[] =>
  startTime < endTime ? [{ day, startTime, endTime }] : []

const timeToMinutes = (value: string) => {
  const [hours, minutes] = value.split(':').map(Number)
  return (hours || 0) * 60 + (minutes || 0)
}

const slotCount = (hours: BookingHours[], duration: number) =>
  hours.reduce((total, row) => {
    const span = timeToMinutes(row.endTime) - timeToMinutes(row.startTime)
    return total + Math.max(0, Math.floor((span - duration) / 15) + 1)
  }, 0)

export function BookingSettingsCard({ slug }: { slug: string }) {
  const [snapshot, setSnapshot] = useState<Snapshot | null>(null)
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState('')
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [enabled, setEnabled] = useState(false)
  const [timeZone, setTimeZone] = useState('')
  const [availability, setAvailability] = useState<BookingHours[]>([])
  const [capacity, setCapacity] = useState(1)
  const [noticeHours, setNoticeHours] = useState(24)
  const [windowDays, setWindowDays] = useState(60)
  const [revision, setRevision] = useState(0)
  const [typeName, setTypeName] = useState('')
  const [typeDuration, setTypeDuration] = useState(60)

  const apply = useCallback((next: Snapshot) => {
    setSnapshot(next)
    setEnabled(next.settings.enabled)
    setTimeZone(next.settings.timeZone)
    setAvailability(next.settings.weeklyAvailability)
    setCapacity(next.settings.maxConcurrentAppointments)
    setNoticeHours(next.settings.minimumNoticeHours)
    setWindowDays(next.settings.bookingWindowDays)
    setRevision(next.settings.revision)
  }, [])

  const load = useCallback(async () => {
    setLoading(true)
    try {
      const response = await fetch(api(slug), { cache: 'no-store' })
      if (!response.ok) {
        setError(await readError(response))
        return
      }
      apply(await response.json() as Snapshot)
      setError('')
    } catch {
      setError('The booking settings could not be read. Check your connection and try again.')
    } finally {
      setLoading(false)
    }
  }, [apply, slug])

  useEffect(() => { void load() }, [load])

  const post = async (body: Record<string, unknown>) => {
    const response = await fetch(api(slug), {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    })
    const parsed = await response.json().catch(() => ({})) as Record<string, unknown>
    if (!response.ok) throw new Error(await readError(new Response(JSON.stringify(parsed), { status: response.status })))
    return parsed
  }

  const saveSettings = async () => {
    setBusy('settings'); setError(''); setNotice('')
    try {
      const result = await post({
        operation: 'update_settings',
        settings: {
          enabled, timeZone: timeZone.trim(), weeklyAvailability: availability,
          maxConcurrentAppointments: capacity, minimumNoticeHours: noticeHours,
          bookingWindowDays: windowDays, expectedRevision: revision,
        },
      })
      const settings = (result as { settings?: BookingSettings }).settings
      if (settings && snapshot) apply({ ...snapshot, settings })
      setNotice('Booking availability saved.')
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Booking availability could not be saved.')
    } finally {
      setBusy('')
    }
  }

  const createType = async () => {
    setBusy('type'); setError(''); setNotice('')
    try {
      const name = typeName.trim()
      // The tenant derives an immutable id from the slug, so the slug is the
      // type's identity and has to be produced here, once.
      const slug = name.toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f]/g, '')
        .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 80)
      if (!slug) throw new Error('Give the appointment type a name that contains letters or numbers.')
      await post({
        operation: 'create_type',
        type: { name, slug, description: '', durationMinutes: typeDuration },
      })
      setTypeName('')
      await load()
      setNotice('Appointment type added.')
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'The appointment type could not be added.')
    } finally {
      setBusy('')
    }
  }

  const setTypeEnabled = async (type: BookingType, next: boolean) => {
    setBusy(type.id); setError(''); setNotice('')
    try {
      await post({
        operation: next ? 'activate_type' : 'deactivate_type',
        id: type.id,
        expectedRevision: type.revision,
      })
      await load()
      setNotice(next ? 'Appointment type is offered.' : 'Appointment type is no longer offered.')
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'The appointment type could not be changed.')
    } finally {
      setBusy('')
    }
  }

  const toggleDay = (day: number) => {
    const existing = availability.filter((row) => row.day === day)
    if (existing.length) {
      setAvailability(availability.filter((row) => row.day !== day))
      return
    }
    const neighbours = availability.filter((row) => row.day < day)
    const start = neighbours.length ? neighbours[neighbours.length - 1].startTime : '09:00'
    const end = neighbours.length ? neighbours[neighbours.length - 1].endTime : '17:00'
    setAvailability([...availability, ...rowsFromDay(day, start, end)].sort((a, b) => a.day - b.day))
  }

  const setDayTime = (day: number, field: 'startTime' | 'endTime', value: string) => {
    setAvailability(availability.map((row) => (row.day === day ? { ...row, [field]: value } : row)))
  }

  if (loading) {
    return (
      <section className="hs-card hs-card-wide">
        <h2>Booking</h2>
        <p className="hs-muted">Loading booking settings…</p>
      </section>
    )
  }

  const types = snapshot?.types || []
  const activeTypes = types.filter((type) => type.enabled)
  const offered = availability.reduce((total, row) => total + Math.max(0, row.day >= 0 ? 1 : 0), 0)

  return (
    <section className="hs-card hs-card-wide">
      <h2>Booking</h2>
      <p className="hs-muted">
        These are the hours visitors can book. A published booking form only offers the
        appointment types you switch on here, and never a time your calendar already holds.
      </p>

      {error ? <p className="hs-alert hs-alert-error" role="alert">{error}</p> : null}
      {notice ? <p className="hs-alert" role="status">{notice}</p> : null}

      <form
        onSubmit={(event) => { event.preventDefault(); void saveSettings() }}
        className="hs-booking-form"
      >
        <div className="hs-inline-form">
          <label className="hs-field">
            <span>Time zone</span>
            <input
              value={timeZone}
              onChange={(event) => setTimeZone(event.target.value)}
              placeholder="America/Cancun"
              maxLength={64}
            />
          </label>
          <label className="hs-field hs-field-narrow">
            <span>Appointments at once</span>
            <input
              type="number" min={1} max={50} value={capacity}
              onChange={(event) => setCapacity(Number(event.target.value) || 1)}
            />
          </label>
          <label className="hs-field hs-field-narrow">
            <span>Minimum notice (hours)</span>
            <input
              type="number" min={0} max={8760} value={noticeHours}
              onChange={(event) => setNoticeHours(Number(event.target.value) || 0)}
            />
          </label>
          <label className="hs-field hs-field-narrow">
            <span>Book up to (days)</span>
            <input
              type="number" min={1} max={365} value={windowDays}
              onChange={(event) => setWindowDays(Number(event.target.value) || 1)}
            />
          </label>
        </div>

        <fieldset className="hs-booking-days">
          <legend>Open hours</legend>
          {DAY_LABELS.map((label, day) => {
            const row = availability.find((candidate) => candidate.day === day)
            return (
              <div key={label} className="hs-booking-day">
                <label className="hs-check">
                  <input
                    type="checkbox"
                    checked={Boolean(row)}
                    onChange={() => toggleDay(day)}
                    aria-label={`Open on ${label}`}
                  />
                  <span>{label}</span>
                </label>
                {row ? (
                  <>
                    <input
                      type="time" value={row.startTime} step={900}
                      onChange={(event) => setDayTime(day, 'startTime', event.target.value)}
                      aria-label={`${label} opening time`}
                    />
                    <span className="hs-booking-dash" aria-hidden="true">–</span>
                    <input
                      type="time" value={row.endTime} step={900}
                      onChange={(event) => setDayTime(day, 'endTime', event.target.value)}
                      aria-label={`${label} closing time`}
                    />
                  </>
                ) : <span className="hs-muted hs-booking-closed">Closed</span>}
              </div>
            )
          })}
        </fieldset>

        <label className="hs-check">
          <input type="checkbox" checked={enabled} onChange={(event) => setEnabled(event.target.checked)} />
          <span>Accept online bookings</span>
        </label>

        <button type="submit" className="hs-button" disabled={busy === 'settings'}>
          {busy === 'settings' ? 'Saving…' : 'Save booking availability'}
        </button>
      </form>

      <h3 className="hs-subheading">Appointment types</h3>
      {types.length ? (
        <ul className="hs-booking-types">
          {types.map((type) => (
            <li key={type.id}>
              <span className="hs-booking-type-name">{type.name}</span>
              <span className="hs-muted">{type.durationMinutes} minutes</span>
              <button
                type="button"
                className="hs-button hs-button-quiet"
                disabled={busy === type.id}
                onClick={() => void setTypeEnabled(type, !type.enabled)}
              >
                {busy === type.id ? 'Saving…' : type.enabled ? 'Stop offering' : 'Offer this type'}
              </button>
            </li>
          ))}
        </ul>
      ) : (
        <p className="hs-muted">
          No appointment types yet. Add one and it becomes bookable from a published booking form.
        </p>
      )}

      <form
        className="hs-inline-form"
        onSubmit={(event) => { event.preventDefault(); void createType() }}
      >
        <label className="hs-field">
          <span>New appointment type</span>
          <input
            value={typeName}
            onChange={(event) => setTypeName(event.target.value)}
            placeholder="Consultation"
            maxLength={120}
            required
          />
        </label>
        <label className="hs-field hs-field-narrow">
          <span>Minutes</span>
          <input
            type="number" min={10} max={480} step={5} value={typeDuration}
            onChange={(event) => setTypeDuration(Number(event.target.value) || 60)}
          />
        </label>
        <button className="hs-button hs-button-quiet" type="submit" disabled={busy === 'type' || !typeName.trim()}>
          {busy === 'type' ? 'Adding…' : 'Add type'}
        </button>
      </form>

      {snapshot ? (
        <dl className="hs-facts">
          <div>
            <dt>Status</dt>
            <dd>
              {enabled && activeTypes.length && offered
                ? `Open for booking — ${activeTypes.length} type${activeTypes.length === 1 ? '' : 's'}, ` +
                  `${slotCount(availability, activeTypes[0].durationMinutes)} slots a week on ${offered} day${offered === 1 ? '' : 's'}.`
                : 'Not open for booking yet.'}
            </dd>
          </div>
        </dl>
      ) : null}
    </section>
  )
}
