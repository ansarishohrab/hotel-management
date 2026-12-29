import { Suspense, lazy, useEffect, useRef, useState } from 'react'
import {
  createUserWithEmailAndPassword,
  onAuthStateChanged,
  sendPasswordResetEmail,
  signInWithEmailAndPassword,
  signOut,
} from '@firebase/auth'
import { auth, missingFirebaseVariables } from './firebase'
import { ApiError, getOnboarding, logActivity, saveHotel, saveProfile } from './api'
import { ConfirmDialog } from './ConfirmDialog'
import { useFocusTrap, useToast } from './ux'

// Lazy-load the dashboard so the auth screen ships a smaller initial bundle.
const LandingPage = lazy(() => import('./LandingPage'))
const RoomDashboard = lazy(() => import('./RoomDashboard'))
const AdminAnalytics = lazy(() => import('./AdminAnalytics'))

// Owner analytics lives at #/admin/analytics (works on static hosting) and
// also answers to the /admin/analytics path when the host serves the app.
function isAdminAnalyticsRoute() {
  if (typeof window === 'undefined') return false
  const hash = window.location.hash.replace(/^#/, '')
  return hash === '/admin/analytics' || window.location.pathname === '/admin/analytics'
}
import './App.css'

const initialProfile = {
  fullName: '',
  email: '',
  role: 'Owner',
}

const initialHotel = {
  name: '',
  propertyType: 'Hotel',
  address: '',
  city: '',
  region: '',
  postalCode: '',
  country: 'India',
}

const firebaseErrorMessages = {
  'auth/email-already-in-use': 'An account already exists for this email. Try signing in instead.',
  'auth/invalid-email': 'Enter a valid email address.',
  'auth/weak-password': 'Choose a password with at least 6 characters.',
  'auth/invalid-credential': 'Email or password is incorrect.',
  'auth/invalid-login-credentials': 'Email or password is incorrect.',
  'auth/user-not-found': 'Email or password is incorrect.',
  'auth/wrong-password': 'Email or password is incorrect.',
  'auth/user-disabled': 'This account has been disabled.',
  'auth/too-many-requests': 'Too many attempts. Please wait before trying again.',
  'auth/operation-not-allowed': 'Email and password sign-in is not enabled for this Firebase project.',
  'auth/network-request-failed': 'Check your internet connection and try again.',
}

function getFirebaseErrorMessage(error, fallback) {
  if (error instanceof ApiError) return error.message
  const errorCode = typeof error?.code === 'string' ? error.code : 'unknown'
  return firebaseErrorMessages[errorCode] || `${fallback} (Firebase error: ${errorCode}).`
}

async function recordAuthActivity(user, action) {
  try {
    await logActivity(user, action)
  } catch (error) {
    console.error(`Could not record authentication activity (${action}):`, error)
  }
}

const benefits = [
  {
    number: '01',
    title: 'Bookings, beautifully organized',
    description: 'Keep every reservation right where you need it.',
  },
  {
    number: '02',
    title: 'A calmer day at the front desk',
    description: 'Spend less time juggling, more time welcoming.',
  },
  {
    number: '03',
    title: 'Your hotel, your pace',
    description: 'Set up the details whenever you’re ready.',
  },
]

const countries = [
  'India', 'United States', 'United Kingdom', 'United Arab Emirates', 'Singapore',
  'Australia', 'Canada', 'Germany', 'France', 'Spain', 'Italy', 'Netherlands',
  'Switzerland', 'Japan', 'Thailand', 'Malaysia', 'Indonesia', 'Vietnam',
  'Sri Lanka', 'Nepal', 'Bangladesh', 'Pakistan', 'South Africa', 'New Zealand',
  'Ireland', 'Portugal', 'Greece', 'Turkey', 'Qatar', 'Saudi Arabia', 'Other',
]

const legalContent = {
  terms: {
    title: 'Terms of Service',
    body: [
      'Placeholder terms — replace with your final legal text before launch.',
      'Roomchart helps independent hotels manage rooms, reservations and guest check-in/check-out. You are responsible for the accuracy of the property, room and guest details you enter, and for keeping your account credentials secure.',
      'The service is provided as-is. We may update features and these terms; continued use after an update means you accept the revised terms.',
    ],
  },
  privacy: {
    title: 'Privacy Policy',
    body: [
      'Placeholder privacy policy — replace with your final legal text before launch.',
      'We store your admin profile, hotel details, room inventory and reservation records so the dashboard can work. Passwords are handled by Firebase Authentication and are never stored in our database.',
      'Guest contact details you enter are used only to manage that guest’s stay. Contact the property owner to request correction or deletion of your data.',
    ],
  },
}

function BrandMark({ onClick }) {
  return (
    <button className="brand brand-button" type="button" onClick={onClick} aria-label="Roomchart home">
      <span className="brand-icon" aria-hidden="true">
        <svg viewBox="0 0 32 32" fill="none">
          <path d="M5 26V12.5L16 5l11 7.5V26H5Z" />
          <path d="M12 26v-8h8v8M10 13h.01M16 13h.01M22 13h.01" />
        </svg>
      </span>
      <span>roomchart<span className="brand-period">.</span></span>
    </button>
  )
}

function LegalModal({ kind, onClose }) {
  const dialogRef = useRef(null)
  useFocusTrap(dialogRef, true)
  useEffect(() => {
    const closeOnEscape = (event) => {
      if (event.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', closeOnEscape)
    return () => window.removeEventListener('keydown', closeOnEscape)
  }, [onClose])
  const content = legalContent[kind]
  return (
    <div className="legal-backdrop" onMouseDown={(event) => {
      if (event.target === event.currentTarget) onClose()
    }}>
      <section ref={dialogRef} className="legal-modal" role="dialog" aria-modal="true" aria-labelledby="legal-title">
        <button autoFocus className="legal-close" type="button" onClick={onClose} aria-label="Close dialog">×</button>
        <h2 id="legal-title">{content.title}</h2>
        {content.body.map((paragraph) => <p key={paragraph}>{paragraph}</p>)}
      </section>
    </div>
  )
}

function PasswordField({ id, label, value, onChange, autoComplete, placeholder, error }) {
  const [isVisible, setIsVisible] = useState(false)
  return (
    <>
      <label className="form-label onboarding-label" htmlFor={id}>{label}</label>
      <div className="password-field">
        <input
          className={`form-control onboarding-control${error ? ' field-error' : ''}`}
          id={id}
          type={isVisible ? 'text' : 'password'}
          autoComplete={autoComplete}
          placeholder={placeholder}
          value={value}
          onChange={onChange}
          aria-invalid={Boolean(error)}
          aria-describedby={error ? `${id}-error` : undefined}
          required
        />
        <button
          className="password-toggle"
          type="button"
          onClick={() => setIsVisible((current) => !current)}
          aria-label={isVisible ? `Hide ${label.toLowerCase()}` : `Show ${label.toLowerCase()}`}
          aria-pressed={isVisible}
        >
          {isVisible ? 'Hide' : 'Show'}
        </button>
      </div>
      {error && <p className="field-error-text" id={`${id}-error`} role="alert">{error}</p>}
    </>
  )
}

function App() {
  const [authEmail, setAuthEmail] = useState('')
  const [authPassword, setAuthPassword] = useState('')
  const [confirmPassword, setConfirmPassword] = useState('')
  const [authMode, setAuthMode] = useState('signup')
  const [step, setStep] = useState('auth')
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [user, setUser] = useState(null)
  const [isSubmittingAuth, setIsSubmittingAuth] = useState(false)
  const [isSendingPasswordReset, setIsSendingPasswordReset] = useState(false)
  const [isCheckingSession, setIsCheckingSession] = useState(Boolean(auth))
  const [isSavingProfile, setIsSavingProfile] = useState(false)
  const [isSavingHotel, setIsSavingHotel] = useState(false)
  const [profile, setProfile] = useState(initialProfile)
  const [hotel, setHotel] = useState(initialHotel)
  const [hotelId, setHotelId] = useState('')
  const [fieldErrors, setFieldErrors] = useState({})
  const [legalKind, setLegalKind] = useState(null)
  const [isEditingHotel, setIsEditingHotel] = useState(false)
  const [isSignOutConfirmOpen, setIsSignOutConfirmOpen] = useState(false)
  const [showAnalytics, setShowAnalytics] = useState(isAdminAnalyticsRoute)
  const [showLanding, setShowLanding] = useState(true)
  const [isSigningOut, setIsSigningOut] = useState(false)
  const hotelSnapshotRef = useRef(null)
  const { showToast, toastElement } = useToast()
  const authModeRef = useRef('signup')
  const pendingAuthNoticeRef = useRef('')

  useEffect(() => {
    if (!auth) return undefined
    let active = true
    const unsubscribe = onAuthStateChanged(auth, (authUser) => {
      if (!active) return

      setUser(authUser)

      if (!authUser) {
        const pendingNotice = pendingAuthNoticeRef.current
        pendingAuthNoticeRef.current = ''
        setError(pendingNotice)
        setProfile(initialProfile)
        setHotel(initialHotel)
        setHotelId('')
        setStep('auth')
        setIsCheckingSession(false)
        return
      }

      setError('')
      setIsCheckingSession(true)
      setProfile({ ...initialProfile, email: authUser.email || '' })
      setHotel(initialHotel)
      setHotelId('')

      const loadOnboarding = async () => {
        try {
          const { profile: savedProfile, hotel: savedHotel } = await getOnboarding(authUser)
          if (!active || auth.currentUser?.uid !== authUser.uid) return

          if (savedProfile) {
            setProfile({
              fullName: savedProfile.fullName || '',
              email: savedProfile.email || authUser.email || '',
              role: savedProfile.role || 'Owner',
            })
          }

          if (savedHotel) {
            setHotel({
              name: savedHotel.name || '',
              propertyType: savedHotel.propertyType || 'Hotel',
              address: savedHotel.address?.street || '',
              city: savedHotel.address?.city || '',
              region: savedHotel.address?.region || '',
              postalCode: savedHotel.address?.postalCode || '',
              country: savedHotel.address?.country || 'India',
            })
            setHotelId(savedHotel.id)
            setStep('done')
            return
          }

          setStep(savedProfile ? 'hotel' : 'profile')
        } catch (loadError) {
          if (!active || auth.currentUser?.uid !== authUser.uid) return
          const message = getFirebaseErrorMessage(loadError, 'Could not load your saved setup.')

          if (authModeRef.current === 'login') {
            pendingAuthNoticeRef.current = message
            try {
              await signOut(auth)
            } catch (signOutError) {
              pendingAuthNoticeRef.current = ''
              setError(`${message} ${getFirebaseErrorMessage(signOutError, 'Could not sign out.')}`)
              setStep('auth')
              setIsCheckingSession(false)
            }
          } else {
            setError(message)
            setStep('profile')
          }
        } finally {
          if (active && auth.currentUser?.uid === authUser.uid) {
            setIsCheckingSession(false)
          }
        }
      }

      loadOnboarding()
    })

    return () => {
      active = false
      unsubscribe()
    }
  }, [])

  useEffect(() => {
    const syncRoute = () => setShowAnalytics(isAdminAnalyticsRoute())
    window.addEventListener('hashchange', syncRoute)
    window.addEventListener('popstate', syncRoute)
    return () => {
      window.removeEventListener('hashchange', syncRoute)
      window.removeEventListener('popstate', syncRoute)
    }
  }, [])

  const leaveAnalytics = () => {
    if (window.location.pathname === '/admin/analytics') {
      window.history.pushState(null, '', '/')
    }
    if (window.location.hash) {
      window.history.pushState(null, '', window.location.pathname)
    }
    setShowAnalytics(false)
  }

  const handleAuthSubmit = async (event) => {
    event.preventDefault()
    const email = authEmail.trim().toLowerCase()

    const errors = {}
    if (!email) errors.email = 'Enter your email address.'
    else if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) errors.email = 'Enter a valid email address.'
    if (!authPassword) errors.password = 'Enter your password.'
    else if (authPassword.length < 6) errors.password = 'Enter a password with at least 6 characters.'
    if (authMode === 'signup' && authPassword && authPassword !== confirmPassword) {
      errors.confirmPassword = 'Your passwords do not match.'
    }
    if (Object.keys(errors).length > 0) {
      setFieldErrors(errors)
      setError('')
      return
    }

    setFieldErrors({})
    setError('')
    setNotice('')
    setIsSubmittingAuth(true)

    try {
      const credential = authMode === 'signup'
        ? await createUserWithEmailAndPassword(auth, email, authPassword)
        : await signInWithEmailAndPassword(auth, email, authPassword)

      await recordAuthActivity(
        credential.user,
        authMode === 'signup' ? 'auth.sign_up' : 'auth.sign_in',
      )
      setUser(credential.user)
      setAuthEmail(credential.user.email || email)
      setAuthPassword('')
      setConfirmPassword('')
      if (authMode === 'signup') setStep('profile')
    } catch (firebaseError) {
      setError(getFirebaseErrorMessage(firebaseError, 'Could not authenticate your account.'))
    } finally {
      setIsSubmittingAuth(false)
    }
  }

  const handlePasswordReset = async () => {
    const email = authEmail.trim().toLowerCase()

    if (!email) {
      setFieldErrors({ email: 'Enter your email address first, then tap Forgot password.' })
      return
    }
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      setFieldErrors({ email: 'Enter a valid email address first, then tap Forgot password.' })
      return
    }
    setFieldErrors({})

    setError('')
    setNotice('')
    setIsSendingPasswordReset(true)

    try {
      await sendPasswordResetEmail(auth, email)
      setNotice('If an account exists for that email, a password reset link has been sent.')
    } catch (firebaseError) {
      setError(getFirebaseErrorMessage(firebaseError, 'Could not send a password reset email.'))
    } finally {
      setIsSendingPasswordReset(false)
    }
  }

  const handleSaveProfile = async (event) => {
    event.preventDefault()

    if (!user) {
      setError('Sign in again before saving your profile.')
      return
    }

    const fullName = profile.fullName.trim()
    const email = user.email || ''

    if (fullName.length < 2) {
      setFieldErrors({ fullName: 'Enter your full name.' })
      return
    }
    if (fullName.length > 80) {
      setFieldErrors({ fullName: 'Keep your name to 80 characters or fewer.' })
      return
    }
    setFieldErrors({})

    if (!email) {
      setError('Your Firebase account must have an email address.')
      return
    }

    setError('')
    setIsSavingProfile(true)

    try {
      await saveProfile(user, {
        fullName,
        role: profile.role,
      })
      setProfile((currentProfile) => ({ ...currentProfile, fullName, email }))
      showToast('Profile saved.')
      setStep('hotel')
    } catch (saveError) {
      setError(getFirebaseErrorMessage(saveError, 'Could not save your profile.'))
    } finally {
      setIsSavingProfile(false)
    }
  }

  const handleSaveHotel = async (event) => {
    event.preventDefault()

    if (!user) {
      setError('Sign in again before saving your hotel.')
      return
    }

    const name = hotel.name.trim()
    const street = hotel.address.trim()
    const city = hotel.city.trim()

    const errors = {}
    if (!name) errors.hotelName = 'Enter the hotel or property name.'
    if (!street) errors.hotelAddress = 'Enter the street address.'
    if (!city) errors.hotelCity = 'Enter the city.'
    if (Object.keys(errors).length > 0) {
      setFieldErrors(errors)
      return
    }
    setFieldErrors({})

    setError('')
    setIsSavingHotel(true)

    try {
      const savedHotel = await saveHotel(user, {
        id: hotelId || undefined,
        name,
        propertyType: hotel.propertyType,
        address: {
          street,
          city,
          region: hotel.region.trim(),
          postalCode: hotel.postalCode.trim(),
          country: hotel.country,
        },
      })
      setHotelId(savedHotel.id)
      setIsEditingHotel(false)
      showToast('Hotel details saved.')
      setStep('done')
    } catch (saveError) {
      setError(getFirebaseErrorMessage(saveError, 'Could not save your hotel details.'))
    } finally {
      setIsSavingHotel(false)
    }
  }

  const clearFieldError = (field) => setFieldErrors((current) => {
    if (!current[field]) return current
    const next = { ...current }
    delete next[field]
    return next
  })

  const updateProfile = (field) => (event) => {
    clearFieldError(field)
    setProfile((currentProfile) => ({
      ...currentProfile,
      [field]: event.target.value,
    }))
    setError('')
  }

  const updateHotel = (field) => (event) => {
    clearFieldError({ name: 'hotelName', address: 'hotelAddress', city: 'hotelCity' }[field] || field)
    setHotel((currentHotel) => ({
      ...currentHotel,
      [field]: event.target.value,
    }))
    setError('')
  }

  const switchAuthMode = (nextMode) => {
    authModeRef.current = nextMode
    setAuthMode(nextMode)
    setAuthPassword('')
    setConfirmPassword('')
    setError('')
    setFieldErrors({})
    setNotice('')
    setStep('auth')
  }

  const goHome = () => {
    setLegalKind(null)
    if (!user) {
      setShowLanding(true)
      window.scrollTo({ top: 0, behavior: 'smooth' })
    }
  }

  const openAuth = (mode) => {
    switchAuthMode(mode)
    setShowLanding(false)
    window.scrollTo({ top: 0 })
  }

  const startEditingHotel = () => {
    hotelSnapshotRef.current = hotel
    setIsEditingHotel(true)
    setFieldErrors({})
    setError('')
    setStep('hotel')
  }

  const cancelEditingHotel = () => {
    if (hotelSnapshotRef.current) setHotel(hotelSnapshotRef.current)
    setIsEditingHotel(false)
    setFieldErrors({})
    setError('')
    setStep('done')
  }

  const handleSignOut = async () => {
    setError('')
    setIsSigningOut(true)
    // Land on Log in (not Create account) with the email prefilled, even if
    // this session started as a sign-up.
    const signedOutEmail = user?.email || authEmail
    authModeRef.current = 'login'
    setAuthMode('login')
    setShowLanding(false)
    if (signedOutEmail) setAuthEmail(signedOutEmail)

    try {
      if (user) await recordAuthActivity(user, 'auth.sign_out')
      await signOut(auth)
      setAuthPassword('')
      setConfirmPassword('')
      setNotice('')
      setError('')
      setIsEditingHotel(false)
      setProfile(initialProfile)
      setHotel(initialHotel)
      setHotelId('')
      setStep('auth')
    } catch (firebaseError) {
      setError(getFirebaseErrorMessage(firebaseError, 'Could not sign out.'))
    } finally {
      setIsSigningOut(false)
      setIsSignOutConfirmOpen(false)
    }
  }

  const currentStepNumber = step === 'auth' ? 1 : step === 'profile' ? 2 : 3

  if (!auth) {
    return (
      <main className="config-screen">
        <h1>Roomchart needs a little configuration</h1>
        <p>
          This deployment is missing its Firebase configuration, so sign-in is
          unavailable. Add the following environment variables and redeploy:
        </p>
        <ul>
          {missingFirebaseVariables.map((name) => <li key={name}><code>{name}</code></li>)}
        </ul>
        <p>See <code>frontend/.env.example</code> for the full list.</p>
      </main>
    )
  }

  if (showAnalytics && !isCheckingSession && user) {
    return (
      <>
        <Suspense fallback={<div className="config-screen" role="status">Loading analytics…</div>}>
          <AdminAnalytics user={user} onBack={leaveAnalytics} />
        </Suspense>
        {toastElement}
      </>
    )
  }

  if (!isCheckingSession && user && step === 'done') {
    return (
      <>
        <Suspense fallback={<div className="config-screen" role="status">Loading your dashboard…</div>}>
          <RoomDashboard
            user={user}
            profile={profile}
            hotel={hotel}
            onSignOut={handleSignOut}
            onEditHotel={startEditingHotel}
            onProfileUpdated={setProfile}
          />
        </Suspense>
        {toastElement}
      </>
    )
  }

  if (!isCheckingSession && !user && step === 'auth' && showLanding && !showAnalytics) {
    return (
      <>
        <Suspense fallback={<div className="config-screen" role="status">Loading Roomchart…</div>}>
          <LandingPage
            onStart={() => openAuth('signup')}
            onLogin={() => openAuth('login')}
            onLegal={setLegalKind}
          />
        </Suspense>
        {legalKind && <LegalModal kind={legalKind} onClose={() => setLegalKind(null)} />}
        {toastElement}
      </>
    )
  }

  return (
    <main className="signup-shell container-fluid p-0">
      <div className="row g-0 min-vh-100">
      <section className="story-panel col-lg-5 d-none d-lg-flex" aria-label="About Roomchart">
        <div className="story-top">
          <BrandMark onClick={goHome} />
          <span className="story-label">Every room, at a glance.</span>
        </div>

        <div className="story-content">
          <p className="eyebrow"><span /> MADE FOR INDEPENDENT HOTELS</p>
          <p className="story-headline">Make room<br />for <em>better</em> days.</p>
          <p className="story-description">
            The little things that make running your hotel feel a whole lot
            easier.
          </p>

          <div className="benefit-list">
            {benefits.map((benefit) => (
              <div className="benefit" key={benefit.number}>
                <span className="benefit-number">{benefit.number}</span>
                <div>
                  <h2>{benefit.title}</h2>
                  <p>{benefit.description}</p>
                </div>
              </div>
            ))}
          </div>
        </div>

        <div className="story-footer">
          <span className="footer-sparkle" aria-hidden="true">✳</span>
          <span>Good stays start behind the scenes.</span>
          <span className="footer-location">BUILT FOR HOSPITALITY</span>
        </div>
        <div className="story-decoration story-decoration-one" aria-hidden="true" />
        <div className="story-decoration story-decoration-two" aria-hidden="true" />
      </section>

      <section className="form-panel col-12 col-lg-7" aria-label="Sign in or create your account">
        <div className="form-top">
          <span className="mobile-brand d-lg-none"><BrandMark onClick={goHome} /></span>
          {user ? (
            <button
              className="text-button header-signout"
              type="button"
              onClick={() => setIsSignOutConfirmOpen(true)}
              disabled={isSigningOut}
            >
              {isSigningOut ? 'Signing out…' : 'Sign out'}
            </button>
          ) : (
            <button
              className="login-link mode-switch"
              type="button"
              onClick={() => switchAuthMode(authMode === 'signup' ? 'login' : 'signup')}
            >
              {authMode === 'signup'
                ? <>Already have an account? <span>Log in</span></>
                : <>New to Roomchart? <span>Create account</span></>}
            </button>
          )}
        </div>

        <div className="form-content">
          {isCheckingSession ? (
            <div className="completion text-center" role="status" aria-live="polite">
              <span className="spinner-border onboarding-spinner" aria-hidden="true" />
              <p className="form-description mt-3">Loading Roomchart…</p>
            </div>
          ) : step === 'done' ? (
            <div className="completion">
              <div className="completion-icon" aria-hidden="true">✓</div>
              <p className="form-eyebrow">SETUP COMPLETE</p>
              <h1 className="form-title">Your hotel is ready.</h1>
              <p className="form-description">
                Your admin profile and hotel details have been saved securely.
              </p>
              <div className="alert alert-light success-notice" role="status">
                <strong>{hotel.name}</strong>
                <span>{hotel.address}, {hotel.city}, {hotel.country}</span>
                <span>{user?.email}</span>
              </div>
              {error && <p className="form-error" role="alert">{error}</p>}
              <button className="text-button" type="button" onClick={() => setStep('hotel')}>
                Update hotel details
              </button>
            </div>
          ) : (
            <>
              {step !== 'auth' && user && (
                <div className="signed-in-note">
                  Signed in as <strong>{user.email}</strong>
                </div>
              )}

              <div className="form-heading">
                {!(step === 'auth' && authMode === 'login') && !isEditingHotel && (
                <div className="step-indicator" aria-label={`Step ${currentStepNumber} of 3`}>
                  {[1, 2, 3].map((number) => (
                    <span
                      key={number}
                      className={number === currentStepNumber ? 'step-active' : number < currentStepNumber ? 'step-done' : ''}
                    />
                  ))}
                  <span>STEP 0{currentStepNumber} <i>/ 03</i></span>
                </div>
                )}
                <p className="form-eyebrow">
                  {isEditingHotel
                    ? 'HOTEL SETTINGS'
                    : step === 'auth'
                      ? authMode === 'signup' ? 'LET’S GET YOU STARTED' : 'WELCOME BACK'
                      : step === 'profile' ? 'YOUR ADMIN PROFILE' : 'YOUR PROPERTY'}
                </p>
                <h1 className="form-title">
                  {isEditingHotel
                    ? 'Hotel settings'
                    : step === 'auth'
                      ? authMode === 'signup' ? 'Your hotel starts here.' : 'Welcome back.'
                      : step === 'profile'
                        ? 'Tell us about yourself.'
                        : 'Tell us about your hotel.'}
                </h1>
                <p className="form-description">
                  {isEditingHotel
                    ? 'Update your property details. Changes apply across your dashboard.'
                    : step === 'auth'
                    ? authMode === 'signup'
                      ? 'Create your admin account with your email and password. Add your hotel details next.'
                      : 'Sign in securely with the email and password on your admin account.'
                      : step === 'profile'
                        ? 'Add your basic details so we can set up your hotel admin profile.'
                        : 'Add the essentials now. You can complete the rest of your property setup later.'}
                </p>
              </div>

              {step === 'auth' ? (
                <form className="signup-form d-flex flex-column" onSubmit={handleAuthSubmit} noValidate>
                  <label className="form-label" htmlFor="auth-email">Email address</label>
                  <input
                    className={`form-control onboarding-control${fieldErrors.email ? ' field-error' : ''}`}
                    id="auth-email"
                    type="email"
                    autoComplete="email"
                    placeholder="you@hotel.com"
                    value={authEmail}
                    onChange={(event) => {
                      setAuthEmail(event.target.value)
                      clearFieldError('email')
                      setError('')
                      setNotice('')
                    }}
                    aria-invalid={Boolean(fieldErrors.email)}
                    aria-describedby={fieldErrors.email ? 'auth-email-error' : undefined}
                    required
                  />
                  {fieldErrors.email && <p className="field-error-text" id="auth-email-error" role="alert">{fieldErrors.email}</p>}
                  <PasswordField
                    id="auth-password"
                    label="Password"
                    value={authPassword}
                    onChange={(event) => {
                      setAuthPassword(event.target.value)
                      clearFieldError('password')
                      setError('')
                    }}
                    autoComplete={authMode === 'signup' ? 'new-password' : 'current-password'}
                    placeholder={authMode === 'signup' ? 'At least 6 characters' : 'Your password'}
                    error={fieldErrors.password}
                  />
                  {authMode === 'signup' && (
                    <p className="password-hint">Use at least 6 characters — longer is stronger.</p>
                  )}
                  {authMode === 'signup' ? (
                    <PasswordField
                      id="confirm-password"
                      label="Confirm password"
                      value={confirmPassword}
                      onChange={(event) => {
                        setConfirmPassword(event.target.value)
                        clearFieldError('confirmPassword')
                        setError('')
                      }}
                      autoComplete="new-password"
                      placeholder="Re-enter your password"
                      error={fieldErrors.confirmPassword}
                    />
                  ) : (
                    <button
                      className="text-button password-reset"
                      type="button"
                      onClick={handlePasswordReset}
                      disabled={isSendingPasswordReset}
                    >
                      {isSendingPasswordReset ? 'Sending reset email…' : 'Forgot password?'}
                    </button>
                  )}
                  {error && <p className="form-error" id="form-error" role="alert">{error}</p>}
                  {notice && <p className="form-notice" role="status">{notice}</p>}
                  <button className="btn btn-primary primary-button" type="submit" disabled={isSubmittingAuth}>
                    {isSubmittingAuth
                      ? 'Please wait…'
                      : authMode === 'signup'
                        ? 'Create account'
                        : 'Sign in'}
                    {!isSubmittingAuth && <span aria-hidden="true">→</span>}
                  </button>
                  {authMode === 'signup' && (
                    <p className="terms text-center">
                      By continuing, you agree to our <button className="terms-link" type="button" onClick={() => setLegalKind('terms')}>Terms</button> and <button className="terms-link" type="button" onClick={() => setLegalKind('privacy')}>Privacy Policy</button>.
                    </p>
                  )}
                </form>
              ) : step === 'profile' ? (
                <form className="signup-form d-flex flex-column" onSubmit={handleSaveProfile} noValidate>
                  <div className="account-email">
                    <span>ACCOUNT EMAIL</span>
                    <strong>{user?.email}</strong>
                  </div>
                  <label className="form-label" htmlFor="full-name">Your full name</label>
                  <input
                    className={`form-control onboarding-control${fieldErrors.fullName ? ' field-error' : ''}`}
                    id="full-name"
                    type="text"
                    autoComplete="name"
                    placeholder="e.g. Alex Morgan"
                    value={profile.fullName}
                    onChange={updateProfile('fullName')}
                    aria-invalid={Boolean(fieldErrors.fullName)}
                    aria-describedby={fieldErrors.fullName ? 'full-name-error' : undefined}
                    required
                  />
                  {fieldErrors.fullName && <p className="field-error-text" id="full-name-error" role="alert">{fieldErrors.fullName}</p>}
                  <label className="form-label onboarding-label" htmlFor="role">Your role</label>
                  <select
                    className="form-select onboarding-control"
                    id="role"
                    value={profile.role}
                    onChange={updateProfile('role')}
                  >
                    <option>Owner</option>
                    <option>General manager</option>
                    <option>Front desk manager</option>
                    <option>Other</option>
                  </select>
                  {error && <p className="form-error" role="alert">{error}</p>}
                  <button className="btn btn-primary primary-button" type="submit" disabled={isSavingProfile}>
                    {isSavingProfile ? 'Saving profile…' : 'Save and continue'}
                    {!isSavingProfile && <span aria-hidden="true">→</span>}
                  </button>
                </form>
              ) : (
                <form className="signup-form d-flex flex-column" onSubmit={handleSaveHotel} noValidate>
                  <div className="row g-2">
                    <div className="col-12">
                      <label className="form-label" htmlFor="hotel-name">Hotel or property name</label>
                      <input
                        className={`form-control onboarding-control${fieldErrors.hotelName ? ' field-error' : ''}`}
                        id="hotel-name"
                        type="text"
                        autoComplete="organization"
                        placeholder="e.g. The Garden House"
                        value={hotel.name}
                        onChange={updateHotel('name')}
                        aria-invalid={Boolean(fieldErrors.hotelName)}
                        aria-describedby={fieldErrors.hotelName ? 'hotel-name-error' : undefined}
                        required
                      />
                      {fieldErrors.hotelName && <p className="field-error-text" id="hotel-name-error" role="alert">{fieldErrors.hotelName}</p>}
                    </div>
                    <div className="col-12">
                      <label className="form-label onboarding-label" htmlFor="property-type">Property type</label>
                      <select
                        className="form-select onboarding-control"
                        id="property-type"
                        value={hotel.propertyType}
                        onChange={updateHotel('propertyType')}
                      >
                        <option>Hotel</option>
                        <option>Resort</option>
                        <option>Guesthouse</option>
                        <option>Other</option>
                      </select>
                    </div>
                    <div className="col-12">
                      <label className="form-label onboarding-label" htmlFor="hotel-address">Street address</label>
                      <input
                        className={`form-control onboarding-control${fieldErrors.hotelAddress ? ' field-error' : ''}`}
                        id="hotel-address"
                        type="text"
                        autoComplete="street-address"
                        placeholder="Building, street, and area"
                        value={hotel.address}
                        onChange={updateHotel('address')}
                        aria-invalid={Boolean(fieldErrors.hotelAddress)}
                        aria-describedby={fieldErrors.hotelAddress ? 'hotel-address-error' : undefined}
                        required
                      />
                      {fieldErrors.hotelAddress && <p className="field-error-text" id="hotel-address-error" role="alert">{fieldErrors.hotelAddress}</p>}
                    </div>
                    <div className="col-12 col-sm-6">
                      <label className="form-label onboarding-label" htmlFor="hotel-city">City</label>
                      <input
                        className={`form-control onboarding-control${fieldErrors.hotelCity ? ' field-error' : ''}`}
                        id="hotel-city"
                        type="text"
                        autoComplete="address-level2"
                        value={hotel.city}
                        onChange={updateHotel('city')}
                        aria-invalid={Boolean(fieldErrors.hotelCity)}
                        aria-describedby={fieldErrors.hotelCity ? 'hotel-city-error' : undefined}
                        required
                      />
                      {fieldErrors.hotelCity && <p className="field-error-text" id="hotel-city-error" role="alert">{fieldErrors.hotelCity}</p>}
                    </div>
                    <div className="col-12 col-sm-6">
                      <label className="form-label onboarding-label" htmlFor="hotel-region">State / region</label>
                      <input
                        className="form-control onboarding-control"
                        id="hotel-region"
                        type="text"
                        autoComplete="address-level1"
                        value={hotel.region}
                        onChange={updateHotel('region')}
                      />
                    </div>
                    <div className="col-12 col-sm-6">
                      <label className="form-label onboarding-label" htmlFor="hotel-postal-code">Postal code</label>
                      <input
                        className="form-control onboarding-control"
                        id="hotel-postal-code"
                        type="text"
                        autoComplete="postal-code"
                        value={hotel.postalCode}
                        onChange={updateHotel('postalCode')}
                      />
                    </div>
                    <div className="col-12 col-sm-6">
                      <label className="form-label onboarding-label" htmlFor="hotel-country">Country</label>
                      <select
                        className="form-select onboarding-control"
                        id="hotel-country"
                        autoComplete="country-name"
                        value={hotel.country}
                        onChange={updateHotel('country')}
                      >
                        {countries.map((country) => <option key={country}>{country}</option>)}
                        {!countries.includes(hotel.country) && <option>{hotel.country}</option>}
                      </select>
                    </div>
                  </div>
                  {error && <p className="form-error" role="alert">{error}</p>}
                  <div className="wizard-actions">
                    {isEditingHotel ? (
                      <button className="text-button" type="button" onClick={cancelEditingHotel} disabled={isSavingHotel}>
                        Cancel
                      </button>
                    ) : (
                      <button className="text-button" type="button" onClick={() => setStep('profile')}>
                        ← Back
                      </button>
                    )}
                    <button className="btn btn-primary primary-button" type="submit" disabled={isSavingHotel}>
                      {isSavingHotel ? 'Saving hotel…' : 'Save hotel'}
                      {!isSavingHotel && <span aria-hidden="true">✓</span>}
                    </button>
                  </div>
                </form>
              )}

              {step === 'auth' && (
                <div className="secure-note">
                  <svg viewBox="0 0 20 20" fill="none" aria-hidden="true">
                    <path d="M10 2.5 3.75 5v4.17c0 3.77 2.67 7.3 6.25 8.33 3.58-1.03 6.25-4.56 6.25-8.33V5L10 2.5Z" />
                    <path d="m7.5 10 1.67 1.67L12.92 8" />
                  </svg>
                  <span>Your password is protected by Firebase Authentication.</span>
                </div>
              )}
            </>
          )}
        </div>

        <div className="form-footer">
          <span>© 2026 Roomchart</span>
          <span className="footer-dot" />
          <span>Made for the people who make a stay.</span>
        </div>
      </section>
      </div>
      {legalKind && <LegalModal kind={legalKind} onClose={() => setLegalKind(null)} />}
      {isSignOutConfirmOpen && (
        <ConfirmDialog
          title="Sign out of Roomchart?"
          message="You can sign back in any time with your email and password."
          confirmLabel="Sign out"
          pending={isSigningOut}
          onConfirm={handleSignOut}
          onCancel={() => setIsSignOutConfirmOpen(false)}
        />
      )}
      {toastElement}
    </main>
  )
}

export default App
