import { useState } from 'react'
import { EmailAuthProvider, reauthenticateWithCredential, updatePassword } from '@firebase/auth'
import { updateProfile } from './api'
import { PROFILE_NAME_MAX_LENGTH, PROFILE_ROLES, getInitials } from './profileUtils'
import './ProfileScreen.css'

const passwordErrorMessages = {
  'auth/wrong-password': 'Your current password is incorrect.',
  'auth/invalid-credential': 'Your current password is incorrect.',
  'auth/invalid-login-credentials': 'Your current password is incorrect.',
  'auth/weak-password': 'Choose a password with at least 6 characters.',
  'auth/requires-recent-login': 'For security, sign out and sign back in, then try changing your password again.',
  'auth/too-many-requests': 'Too many attempts. Please wait before trying again.',
  'auth/network-request-failed': 'Check your internet connection and try again.',
  'auth/user-disabled': 'This account has been disabled.',
}

function ProfilePasswordField({ id, label, value, onChange, autoComplete, error }) {
  const [isVisible, setIsVisible] = useState(false)
  return (
    <div className="profile-field">
      <label htmlFor={id}>{label}</label>
      <div className="profile-password-field">
        <input
          className={error ? 'profile-input field-error' : 'profile-input'}
          id={id}
          type={isVisible ? 'text' : 'password'}
          autoComplete={autoComplete}
          value={value}
          onChange={onChange}
          aria-invalid={Boolean(error)}
          aria-describedby={error ? `${id}-error` : undefined}
          required
        />
        <button
          className="profile-password-toggle"
          type="button"
          onClick={() => setIsVisible((current) => !current)}
          aria-label={isVisible ? `Hide ${label.toLowerCase()}` : `Show ${label.toLowerCase()}`}
          aria-pressed={isVisible}
        >
          {isVisible ? 'Hide' : 'Show'}
        </button>
      </div>
      {error && <p className="profile-field-error" id={`${id}-error`} role="alert">{error}</p>}
    </div>
  )
}

function ProfileScreen({ user, profile, hotel, onProfileUpdated, onRequestSignOut, isSigningOut, showToast }) {
  const [form, setForm] = useState({ fullName: profile.fullName || '', role: profile.role || 'Owner' })
  const [fieldErrors, setFieldErrors] = useState({})
  const [saveError, setSaveError] = useState('')
  const [isSaving, setIsSaving] = useState(false)
  const [passwordForm, setPasswordForm] = useState({ current: '', next: '', confirm: '' })
  const [passwordErrors, setPasswordErrors] = useState({})
  const [passwordError, setPasswordError] = useState('')
  const [isChangingPassword, setIsChangingPassword] = useState(false)

  const savedFullName = profile.fullName || ''
  const savedRole = profile.role || 'Owner'
  // Keep the form in sync when the saved profile changes (e.g. after a save),
  // without clobbering in-progress edits on unrelated renders.
  const [prevSaved, setPrevSaved] = useState({ fullName: savedFullName, role: savedRole })
  if (prevSaved.fullName !== savedFullName || prevSaved.role !== savedRole) {
    setPrevSaved({ fullName: savedFullName, role: savedRole })
    setForm({ fullName: savedFullName, role: savedRole })
  }

  const isDirty = form.fullName.trim() !== savedFullName || form.role !== savedRole
  const email = user.email || profile.email || ''

  const updateField = (field) => (event) => {
    setForm((current) => ({ ...current, [field]: event.target.value }))
    setFieldErrors((current) => ({ ...current, [field]: undefined }))
    setSaveError('')
  }

  const cancelEdits = () => {
    setForm({ fullName: savedFullName, role: savedRole })
    setFieldErrors({})
    setSaveError('')
  }

  const handleSaveProfile = async (event) => {
    event.preventDefault()
    const fullName = form.fullName.trim()

    const errors = {}
    if (fullName.length < 2) errors.fullName = 'Enter your full name.'
    else if (fullName.length > PROFILE_NAME_MAX_LENGTH) {
      errors.fullName = `Keep your name to ${PROFILE_NAME_MAX_LENGTH} characters or fewer.`
    }
    if (!PROFILE_ROLES.includes(form.role)) errors.role = 'Choose a valid role.'
    if (Object.keys(errors).length > 0) {
      setFieldErrors(errors)
      return
    }

    setFieldErrors({})
    setSaveError('')
    setIsSaving(true)
    try {
      const savedProfile = await updateProfile(user, { fullName, role: form.role })
      onProfileUpdated({
        fullName: savedProfile.fullName,
        email: savedProfile.email || email,
        role: savedProfile.role,
      })
      showToast('Profile updated.')
    } catch (error) {
      setSaveError(error instanceof Error ? error.message : 'Could not save your profile. Please try again.')
    } finally {
      setIsSaving(false)
    }
  }

  const updatePasswordField = (field) => (event) => {
    setPasswordForm((current) => ({ ...current, [field]: event.target.value }))
    setPasswordErrors((current) => ({ ...current, [field]: undefined }))
    setPasswordError('')
  }

  const handleChangePassword = async (event) => {
    event.preventDefault()

    const errors = {}
    if (!passwordForm.current) errors.current = 'Enter your current password.'
    if (!passwordForm.next) errors.next = 'Enter a new password.'
    else if (passwordForm.next.length < 6) errors.next = 'Choose a password with at least 6 characters.'
    else if (passwordForm.next === passwordForm.current) {
      errors.next = 'Choose a password that is different from your current one.'
    }
    if (passwordForm.next && passwordForm.confirm !== passwordForm.next) {
      errors.confirm = 'Your new passwords do not match.'
    }
    if (Object.keys(errors).length > 0) {
      setPasswordErrors(errors)
      return
    }
    if (!email) {
      setPasswordError('Your account must have an email address to change its password.')
      return
    }

    setPasswordErrors({})
    setPasswordError('')
    setIsChangingPassword(true)
    try {
      const credential = EmailAuthProvider.credential(email, passwordForm.current)
      await reauthenticateWithCredential(user, credential)
      await updatePassword(user, passwordForm.next)
      setPasswordForm({ current: '', next: '', confirm: '' })
      showToast('Password changed.')
    } catch (error) {
      const code = typeof error?.code === 'string' ? error.code : ''
      setPasswordError(
        passwordErrorMessages[code]
        || 'Could not change your password. Please try again.',
      )
    } finally {
      setIsChangingPassword(false)
    }
  }

  return (
    <div className="dashboard-content profile-screen">
      <div className="dashboard-heading">
        <div>
          <p className="dashboard-eyebrow">YOUR ACCOUNT</p>
          <h1>Profile</h1>
          <p className="dashboard-subtitle">Your details for {hotel.name}.</p>
        </div>
      </div>

      <section className="profile-card" aria-labelledby="profile-details-title">
        <div className="profile-identity">
          <span className="profile-avatar" aria-hidden="true">{getInitials(savedFullName, email)}</span>
          <div className="profile-identity-text">
            <strong title={savedFullName}>{savedFullName || 'Your name'}</strong>
            <span>{savedRole} · {hotel.name}</span>
            <span title={email}>{email}</span>
          </div>
        </div>

        <h2 id="profile-details-title">Profile details</h2>
        <form className="profile-form" onSubmit={handleSaveProfile} noValidate>
          <div className="profile-field">
            <label htmlFor="profile-full-name">Your full name</label>
            <input
              className={fieldErrors.fullName ? 'profile-input field-error' : 'profile-input'}
              id="profile-full-name"
              type="text"
              autoComplete="name"
              placeholder="e.g. Alex Morgan"
              value={form.fullName}
              onChange={updateField('fullName')}
              aria-invalid={Boolean(fieldErrors.fullName)}
              aria-describedby={fieldErrors.fullName ? 'profile-full-name-error' : undefined}
              required
            />
            {fieldErrors.fullName && (
              <p className="profile-field-error" id="profile-full-name-error" role="alert">{fieldErrors.fullName}</p>
            )}
          </div>

          <div className="profile-field">
            <label htmlFor="profile-role">Your role</label>
            <select
              className={fieldErrors.role ? 'profile-input field-error' : 'profile-input'}
              id="profile-role"
              value={form.role}
              onChange={updateField('role')}
              aria-invalid={Boolean(fieldErrors.role)}
              aria-describedby={fieldErrors.role ? 'profile-role-error' : undefined}
            >
              {PROFILE_ROLES.map((role) => <option key={role}>{role}</option>)}
              {!PROFILE_ROLES.includes(form.role) && <option>{form.role}</option>}
            </select>
            {fieldErrors.role && (
              <p className="profile-field-error" id="profile-role-error" role="alert">{fieldErrors.role}</p>
            )}
          </div>

          <div className="profile-field">
            <label htmlFor="profile-email">Account email</label>
            <input
              className="profile-input"
              id="profile-email"
              type="email"
              autoComplete="email"
              value={email}
              readOnly
              aria-describedby="profile-email-hint"
            />
            <p className="profile-hint" id="profile-email-hint">
              This is the email you sign in with. It can’t be changed in Roomchart yet.
            </p>
          </div>

          {saveError && <p className="profile-form-error" role="alert">{saveError}</p>}

          <div className="profile-actions">
            <button
              className="profile-cancel-button"
              type="button"
              onClick={cancelEdits}
              disabled={!isDirty || isSaving}
            >
              Cancel
            </button>
            <button className="profile-save-button" type="submit" disabled={!isDirty || isSaving}>
              {isSaving ? 'Saving…' : 'Save profile'}
            </button>
          </div>
        </form>
      </section>

      <section className="profile-card" aria-labelledby="change-password-title">
        <h2 id="change-password-title">Change password</h2>
        <p className="profile-card-description">
          Confirm your current password, then choose a new one with at least 6 characters.
        </p>
        <form className="profile-form" onSubmit={handleChangePassword} noValidate>
          <ProfilePasswordField
            id="profile-current-password"
            label="Current password"
            value={passwordForm.current}
            onChange={updatePasswordField('current')}
            autoComplete="current-password"
            error={passwordErrors.current}
          />
          <ProfilePasswordField
            id="profile-new-password"
            label="New password"
            value={passwordForm.next}
            onChange={updatePasswordField('next')}
            autoComplete="new-password"
            error={passwordErrors.next}
          />
          <ProfilePasswordField
            id="profile-confirm-password"
            label="Confirm new password"
            value={passwordForm.confirm}
            onChange={updatePasswordField('confirm')}
            autoComplete="new-password"
            error={passwordErrors.confirm}
          />
          {passwordError && <p className="profile-form-error" role="alert">{passwordError}</p>}
          <div className="profile-actions">
            <button className="profile-save-button" type="submit" disabled={isChangingPassword}>
              {isChangingPassword ? 'Changing…' : 'Change password'}
            </button>
          </div>
        </form>
      </section>

      <section className="profile-card profile-signout-card" aria-labelledby="profile-signout-title">
        <div>
          <h2 id="profile-signout-title">Sign out</h2>
          <p className="profile-card-description">
            Signed in as {email}. You can sign back in any time.
          </p>
        </div>
        <button
          className="profile-signout-button"
          type="button"
          onClick={onRequestSignOut}
          disabled={isSigningOut}
        >
          {isSigningOut ? 'Signing out…' : 'Sign out'}
        </button>
      </section>
    </div>
  )
}

export default ProfileScreen
