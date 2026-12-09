import { useEffect, useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, Navigate, useNavigate, useSearchParams } from 'react-router';
import { useApi, useAppConfig } from '../api/ApiContext';
import { ApiError } from '../api/client';
import type { User } from '../api/types';
import { useAuth } from '../auth/AuthContext';
import { HOME_OF } from '../auth/RequireRole';
import { SocialSignIn } from '../auth/SocialSignIn';
import { ErrorText } from '../components/ErrorText';
import { FieldError } from '../components/FieldError';
import { Icon } from '../components/Icon';
import { ResendVerification } from '../components/ResendVerification';
import { isValidEmail, isValidPhone } from '../lib/checks';
import { useAction } from '../lib/useAction';
import { useValidation } from '../lib/useValidation';
import { invitedAsPro, rememberInvite } from '../lib/invite';
import { forgetReferral, rememberedReferral } from '../lib/referral';

export type Method = 'email' | 'phone';

function LegalLinks() {
  const { t } = useTranslation();
  const config = useAppConfig();
  return (
    <p className="tiny muted center">
      {t('signIn.agree')} {/* The published terms when configured, otherwise the terms in the app. */}
      {config.termsUrl ? (
        <a href={config.termsUrl} target="_blank" rel="noreferrer">
          {t('signIn.terms')}
        </a>
      ) : (
        <Link to="/terms">{t('signIn.terms')}</Link>
      )}
      {config.privacyUrl && ` ${t('common.and')} `}
      {config.privacyUrl && (
        <a href={config.privacyUrl} target="_blank" rel="noreferrer">
          {t('signIn.privacy')}
        </a>
      )}
    </p>
  );
}

function EmailLogin() {
  const { t } = useTranslation();
  const api = useApi();
  const { setUser } = useAuth();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [visible, setVisible] = useState(false);
  const { run, busy, error } = useAction();
  const form = useValidation(
    {
      email: !email.trim() ? t('validation.emailMissing') : !isValidEmail(email) && t('validation.emailInvalid'),
      password: !password && t('validation.passwordMissing'),
    },
    { email: 'login-email', password: 'login-password' },
  );

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!form.check()) {
      return;
    }
    const result = await run(() => api.post<{ user: User }>('/auth/login', { email: email.trim(), password }));
    if (result) {
      setUser(result.user);
    }
  }

  return (
    <form className="stack" onSubmit={submit} noValidate>
      <div className="field">
        <label htmlFor="login-email">{t('signUp.email')}</label>
        <input
          id="login-email"
          type="email"
          inputMode="email"
          autoComplete="email"
          required
          value={email}
          {...form.describe('email')}
          onChange={(event) => setEmail(event.target.value)}
        />
        <FieldError id="login-email" message={form.message('email')} />
      </div>
      <div className="field">
        <label htmlFor="login-password">{t('signUp.password')}</label>
        <div className="password-input">
          <input
            id="login-password"
            type={visible ? 'text' : 'password'}
            autoComplete="current-password"
            required
            value={password}
            {...form.describe('password')}
            onChange={(event) => setPassword(event.target.value)}
          />
          <button
            type="button"
            className="reveal"
            aria-controls="login-password"
            aria-pressed={visible}
            aria-label={visible ? t('signUp.hidePassword') : t('signUp.showPassword')}
            onClick={() => setVisible((v) => !v)}
          >
            {visible ? t('signUp.hide') : t('signUp.show')}
          </button>
        </div>
        <FieldError id="login-password" message={form.message('password')} />
        <Link to="/forgot-password" className="forgot-link small">
          {t('signIn.forgot')}
        </Link>
      </div>
      {error instanceof ApiError && error.code === 'email_not_verified' ? (
        <div className="stack">
          <p className="error-text" role="alert">
            {t('errors.email_not_verified')}
          </p>
          <ResendVerification email={email} />
        </div>
      ) : (
        <ErrorText error={error} />
      )}
      <button className="cta" type="submit" disabled={busy}>
        {busy ? t('common.checking') : t('signIn.logIn')}
      </button>
    </form>
  );
}

function PhoneLogin({ onSent }: { onSent: (phone: string) => void }) {
  const { t } = useTranslation();
  const api = useApi();
  const [phone, setPhone] = useState('');
  const { run, busy, error } = useAction();
  const form = useValidation(
    { phone: !phone.trim() ? t('validation.phoneMissing') : !isValidPhone(phone) && t('errors.invalid_phone') },
    { phone: 'phone' },
  );

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!form.check()) {
      return;
    }
    const result = await run(() => api.post<{ phone: string }>('/auth/phone/start', { phone }));
    if (result) {
      onSent(result.phone);
    }
  }

  return (
    <form className="stack" onSubmit={submit} noValidate>
      <div className="field">
        <label htmlFor="phone">{t('signIn.phone')}</label>
        <input
          id="phone"
          type="tel"
          inputMode="tel"
          autoComplete="tel"
          required
          placeholder={t('signIn.phonePlaceholder')}
          value={phone}
          {...form.describe('phone')}
          onChange={(event) => setPhone(event.target.value)}
        />
        <FieldError id="phone" message={form.message('phone')} />
        <span className="hint">{t('signIn.phoneHint')}</span>
      </div>
      <ErrorText error={error} />
      <button className="cta" type="submit" disabled={busy}>
        <Icon name="phone" /> {busy ? t('common.sending') : t('signIn.sendCode')}
      </button>
      {/* Phone log-in has no password, but someone who uses email may be on this tab: the reset is one click away. */}
      <p className="small center muted">
        {t('signIn.forgotPhoneHint')} <Link to="/forgot-password">{t('signIn.forgotOther')}</Link>
      </p>
    </form>
  );
}

function LoginStep({ method, onMethod, onSent }: { method: Method; onMethod: (m: Method) => void; onSent: (phone: string) => void }) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const methods: Method[] = ['email', 'phone'];
  return (
    <div className="signin">
      <div className="signin-hero">
        <span className="logo-mark big">
          <Icon name="leaf" />
        </span>
        <p className="brand">{t('app.name')}</p>
        <p className="muted">{t('signIn.tagline')}</p>
      </div>
      <h1 className="signin-title">{t('signIn.title')}</h1>
      {/* Google and Apple, when the API has them on (D147). */}
      <SocialSignIn />
      <div className="seg wide-seg" role="group" aria-label={t('signIn.methodLabel')}>
        {methods.map((m) => (
          <button key={m} type="button" className={m === method ? 'on' : ''} aria-pressed={m === method} onClick={() => onMethod(m)}>
            {t(`signIn.method.${m}`)}
          </button>
        ))}
      </div>
      {method === 'email' ? <EmailLogin /> : <PhoneLogin onSent={onSent} />}
      <div className="switch-account">
        <span className="small">{t('signIn.noAccount')}</span>
        <button type="button" className="btn btn-ghost" onClick={() => navigate('/signup')}>
          {t('signIn.signUp')}
        </button>
      </div>
      <LegalLinks />
    </div>
  );
}

function CodeStep({ phone, onBack }: { phone: string; onBack: () => void }) {
  const { t } = useTranslation();
  const api = useApi();
  const { setUser } = useAuth();
  const [code, setCode] = useState('');
  const { run, busy, error } = useAction();
  const resend = useAction();
  const [resent, setResent] = useState(false);
  const form = useValidation(
    { code: code.length === 0 ? t('validation.codeMissing') : code.length !== 6 && t('validation.codeLength') },
    { code: 'code' },
  );

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!form.check()) {
      return;
    }
    const result = await run(() => api.post<{ user: User }>('/auth/phone/verify', { phone, code }));
    if (result) {
      setUser(result.user);
    }
  }

  return (
    <form className="signin" onSubmit={submit} noValidate>
      <h1>{t('signIn.codeTitle')}</h1>
      <p className="muted">{t('signIn.codeSent', { phone })}</p>
      <div className="field">
        <label htmlFor="code">{t('signIn.code')}</label>
        <input
          id="code"
          className="code-input"
          inputMode="numeric"
          autoComplete="one-time-code"
          pattern="[0-9]{6}"
          maxLength={6}
          required
          value={code}
          {...form.describe('code')}
          onChange={(event) => setCode(event.target.value.replace(/\D/g, ''))}
        />
        <FieldError id="code" message={form.message('code')} />
      </div>
      <ErrorText error={error ?? resend.error} />
      <button className="cta" type="submit" disabled={busy}>
        {busy ? t('common.checking') : t('signIn.verify')}
      </button>
      <div className="row between">
        <button type="button" className="link" onClick={onBack}>
          {t('signIn.changeNumber')}
        </button>
        <button
          type="button"
          className="link"
          disabled={resend.busy}
          onClick={() => void resend.run(() => api.post('/auth/phone/start', { phone })).then((r) => setResent(r !== undefined))}
        >
          {resent ? t('signIn.resent') : t('signIn.resend')}
        </button>
      </div>
    </form>
  );
}

function RoleStep() {
  const { t } = useTranslation();
  const api = useApi();
  const { state, setUser } = useAuth();
  const [role, setRole] = useState<'customer' | 'pro'>(() => (invitedAsPro() ? 'pro' : 'customer'));
  // People who signed up with email already gave their name and are not asked again (D117). Only an account
  // without one (phone sign-up) is asked, so this is decided once from the account, not from what is typed.
  const [knowsName] = useState(() => state.status === 'signedIn' && !!state.user.firstName?.trim());
  const [firstName, setFirstName] = useState('');
  const [referralCode] = useState(() => rememberedReferral());
  const { run, busy, error } = useAction();
  const form = useValidation(
    { firstName: !knowsName && !firstName.trim() && t('validation.firstNameMissing') },
    { firstName: 'firstName' },
  );

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!form.check()) {
      return;
    }
    // A friend's referral link opened on this device (D140) goes with becoming a customer; the API ignores a code
    // that does not work, so signing up never fails because of it.
    const body = {
      role,
      ...(knowsName ? {} : { firstName: firstName.trim() }),
      ...(role === 'customer' && referralCode ? { referralCode } : {}),
    };
    const result = await run(() => api.post<{ user: User; referred?: boolean }>('/account/role', body));
    if (result) {
      if (role === 'customer') forgetReferral();
      setUser(result.user);
    }
  }

  const options = [
    { value: 'customer' as const, icon: 'home' as const, title: t('signIn.roleCustomer'), text: t('signIn.roleCustomerText') },
    { value: 'pro' as const, icon: 'wrench' as const, title: t('signIn.rolePro'), text: t('signIn.roleProText') },
  ];

  return (
    <form className="signin" onSubmit={submit} noValidate>
      <h1>{t('signIn.welcome')}</h1>
      <fieldset className="choices">
        <legend className="muted">{t('signIn.roleQuestion')}</legend>
        {options.map((option) => (
          <label key={option.value} className={`svc ${role === option.value ? 'on' : ''}`}>
            <input
              type="radio"
              name="role"
              className="visually-hidden"
              value={option.value}
              checked={role === option.value}
              onChange={() => setRole(option.value)}
            />
            <span className="ci">
              <Icon name={option.icon} />
            </span>
            <span className="grow">
              <span className="b block">{option.title}</span>
              <span className="small muted">{option.text}</span>
            </span>
            <span className="radio" aria-hidden="true" />
          </label>
        ))}
      </fieldset>
      {!knowsName && (
        <div className="field">
          <label htmlFor="firstName">{t('signIn.firstName')}</label>
          <input
            id="firstName"
            autoComplete="given-name"
            required
            maxLength={60}
            value={firstName}
            {...form.describe('firstName')}
            onChange={(event) => setFirstName(event.target.value)}
          />
          <FieldError id="firstName" message={form.message('firstName')} />
        </div>
      )}
      {role === 'customer' && referralCode && (
        <p className="info" role="status">
          <Icon name="gift" />
          <span>{t('referral.roleNote')}</span>
        </p>
      )}
      <ErrorText error={error} />
      <button className={`cta ${role === 'pro' ? 'dark' : ''}`} type="submit" disabled={busy}>
        {role === 'pro' ? t('signIn.openPro') : t('signIn.openCustomer')} <Icon name="arrowR" />
      </button>
    </form>
  );
}

export function SignInPage() {
  const { state } = useAuth();
  const [phone, setPhone] = useState<string | null>(null);
  const [params, setParams] = useSearchParams();
  // Remembered before the sign-in steps change the address (see lib/invite).
  useEffect(() => rememberInvite(params), [params]);
  const method: Method = params.get('method') === 'phone' ? 'phone' : 'email';
  const setMethod = (next: Method) => setParams(next === 'phone' ? { method: 'phone' } : {}, { replace: true });

  if (state.status === 'signedIn') {
    return state.user.role ? (
      <Navigate to={HOME_OF[state.user.role]} replace />
    ) : (
      <div className="app-frame">
        <main className="app-body">
          <RoleStep />
        </main>
      </div>
    );
  }
  return (
    <div className="app-frame signin-frame">
      <main className="app-body">
        {phone ? (
          <CodeStep phone={phone} onBack={() => setPhone(null)} />
        ) : (
          <LoginStep method={method} onMethod={setMethod} onSent={setPhone} />
        )}
      </main>
    </div>
  );
}
