import { Link } from 'react-router'
import { AuthHeading, AuthIntro, AuthScreen, BrandMark, Notice } from '../components/ui'

const LEGAL = {
  terms: { title: 'Terms of Service', body: "Pocky's Terms of Service are being written and will be published here before launch." },
  privacy: { title: 'Privacy Policy', body: "Pocky's Privacy Policy is being written and will be published here before launch." },
} as const

/** Placeholder pages until the real documents exist (clearly labelled as such). */
export function LegalPlaceholderPage({ kind }: { kind: keyof typeof LEGAL }) {
  const doc = LEGAL[kind]
  return (
    <AuthScreen labelledBy="legal-title">
      <BrandMark />
      <AuthHeading id="legal-title">{doc.title}</AuthHeading>
      <Notice tone="info">Draft placeholder: the final document isn't available yet.</Notice>
      <AuthIntro>{doc.body}</AuthIntro>
      <Link to="/" className="font-extrabold underline underline-offset-2">
        Back to Pocky
      </Link>
    </AuthScreen>
  )
}

export function NotFoundPage() {
  return (
    <AuthScreen labelledBy="notfound-title">
      <BrandMark />
      <AuthHeading id="notfound-title">This page wandered off 🙈</AuthHeading>
      <AuthIntro>We couldn't find what you were looking for.</AuthIntro>
      <Link to="/" className="font-extrabold underline underline-offset-2">
        Back to Pocky
      </Link>
    </AuthScreen>
  )
}

/** Shown instead of the app when the Supabase connection isn't configured. Never falls back to fake data. */
export function SetupRequiredPage({ problems }: { problems: string[] }) {
  return (
    <AuthScreen labelledBy="setup-title">
      <BrandMark />
      <AuthHeading id="setup-title">Pocky isn't connected yet</AuthHeading>
      <AuthIntro>This copy of Pocky doesn't know which Supabase project to use, so sign-in is unavailable.</AuthIntro>
      <Notice>
        <ul className="m-0 grid gap-1 pl-4">
          {problems.map((p) => (
            <li key={p}>{p}</li>
          ))}
        </ul>
      </Notice>
      <p className="mt-0 mb-0 text-left text-sm text-mute">
        Copy <code className="font-bold text-ink">.env.example</code> to <code className="font-bold text-ink">.env.local</code>,
        fill in your project's URL and publishable key, then restart the dev server. See the README for details.
      </p>
    </AuthScreen>
  )
}
