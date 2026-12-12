import type { ReactNode } from 'react'
import { cx } from './ui'

/* Line icons in the prototype's style: 24×24 viewBox, 2px stroke, round-ish shapes, currentColor. */

function Icon({ children, className, strokeWidth = 2 }: { children: ReactNode; className?: string; strokeWidth?: number }) {
  return (
    <svg
      className={cx('size-[18px] shrink-0', className)}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={strokeWidth}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      {children}
    </svg>
  )
}

type P = { className?: string }

export const HomeIcon = (p: P) => <Icon {...p}><path d="M4 11l8-7 8 7v8a1 1 0 0 1-1 1h-4v-6H9v6H5a1 1 0 0 1-1-1z" /></Icon>
export const GroupsIcon = (p: P) => <Icon {...p}><circle cx="9" cy="8" r="3.2" /><path d="M3 19c.6-3.3 3-5 6-5s5.4 1.7 6 5" /><path d="M16 5.3a3 3 0 0 1 0 5.4M18 14.4c1.6.7 2.6 2.2 3 4.6" /></Icon>
export const ReceiptIcon = (p: P) => <Icon {...p}><path d="M6 3h12v18l-3-2-3 2-3-2-3 2z" /><path d="M9 8h6M9 12h6M9 16h3" /></Icon>
export const LedgerIcon = (p: P) => <Icon {...p}><path d="M5 4h11a3 3 0 0 1 3 3v13H8a3 3 0 0 1-3-3z" /><path d="M5 17a3 3 0 0 1 3-3h11M9 8h6" /></Icon>
export const SettleIcon = (p: P) => <Icon {...p}><path d="M12 4v16M5 8h14M5 8l-3 6h6zM19 8l-3 6h6z" /></Icon>
export const ChartIcon = (p: P) => <Icon {...p}><path d="M4 20V4M4 20h16M8 16v-5M12 16V8M16 16v-3" /></Icon>
export const BellIcon = (p: P) => <Icon {...p}><path d="M6 16V11a6 6 0 1 1 12 0v5l1.5 2h-15z" /><path d="M10 20.5a2.2 2.2 0 0 0 4 0" /></Icon>
export const UserIcon = (p: P) => <Icon {...p}><circle cx="12" cy="8" r="4" /><path d="M4 21c.8-4 4-6 8-6s7.2 2 8 6" /></Icon>
export const SettingsIcon = (p: P) => (
  <Icon {...p}>
    <circle cx="12" cy="12" r="3" />
    <path d="M19.4 15a1.6 1.6 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.6 1.6 0 0 0-1.8-.3 1.6 1.6 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.6 1.6 0 0 0-1-1.5 1.6 1.6 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.6 1.6 0 0 0 .3-1.8 1.6 1.6 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.6 1.6 0 0 0 1.5-1 1.6 1.6 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.6 1.6 0 0 0 1.8.3H9a1.6 1.6 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.6 1.6 0 0 0 1 1.5 1.6 1.6 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.6 1.6 0 0 0-.3 1.8V9a1.6 1.6 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.6 1.6 0 0 0-1.5 1z" />
  </Icon>
)
export const PlusIcon = (p: P) => <Icon {...p} strokeWidth={2.4}><path d="M12 5v14M5 12h14" /></Icon>
export const MenuIcon = (p: P) => <Icon {...p}><path d="M4 7h16M4 12h16M4 17h16" /></Icon>
export const CloseIcon = (p: P) => <Icon {...p}><path d="M6 6l12 12M18 6L6 18" /></Icon>
export const ScanIcon = (p: P) => <Icon {...p}><path d="M4 8V6a2 2 0 0 1 2-2h2M16 4h2a2 2 0 0 1 2 2v2M20 16v2a2 2 0 0 1-2 2h-2M8 20H6a2 2 0 0 1-2-2v-2M7 12h10" /></Icon>
export const CameraIcon = (p: P) => <Icon {...p}><path d="M4 8.5A1.5 1.5 0 0 1 5.5 7H8l1.5-2h5L16 7h2.5A1.5 1.5 0 0 1 20 8.5v9a1.5 1.5 0 0 1-1.5 1.5h-13A1.5 1.5 0 0 1 4 17.5z" /><circle cx="12" cy="12.5" r="3.5" /></Icon>
export const ImageIcon = (p: P) => <Icon {...p}><rect x="3.5" y="4.5" width="17" height="15" rx="2" /><circle cx="9" cy="9.5" r="1.6" /><path d="M20.5 15.5l-5-5-9 9" /></Icon>
export const RotateIcon = (p: P) => <Icon {...p}><path d="M20 12a8 8 0 1 1-2.3-5.7M20 4v5h-5" /><rect x="9" y="9.5" width="6" height="5" rx="1" /></Icon>
export const WalletIcon = (p: P) => <Icon {...p}><rect x="3" y="5" width="18" height="15" rx="3" /><path d="M3 10h18M16 15h1" /></Icon>
export const PiggyIcon = (p: P) => <Icon {...p}><path d="M5 11a7 6 0 0 1 12-3h2l-1 3.5 2 1V15h-2.5A7 6 0 0 1 14 18v2h-3v-1.5H9V20H6v-3A6 6 0 0 1 5 11z" /><path d="M10 7.5h3" /></Icon>
export const ArrowUpRightIcon = (p: P) => <Icon {...p}><path d="M7 17L17 7M9 7h8v8" /></Icon>
export const ArrowDownLeftIcon = (p: P) => <Icon {...p}><path d="M17 7L7 17M15 17H7V9" /></Icon>
export const ClockIcon = (p: P) => <Icon {...p}><circle cx="12" cy="12" r="9" /><path d="M12 7v5l3 2" /></Icon>
export const ChevronRightIcon = (p: P) => <Icon {...p}><path d="M9 6l6 6-6 6" /></Icon>
export const LogOutIcon = (p: P) => <Icon {...p}><path d="M14 4h4a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2h-4M9 16l-4-4 4-4M5 12h11" /></Icon>
export const RetryIcon = (p: P) => <Icon {...p}><path d="M20 11a8 8 0 1 0-2.3 5.7M20 5v6h-6" /></Icon>

export function ArrowRightIcon(p: P) {
  return <Icon {...p}><path d="M5 12h14M13 6l6 6-6 6" /></Icon>
}

export function CheckIcon(p: P) {
  return <Icon {...p} strokeWidth={2.4}><path d="M5 12l5 5 9-10" /></Icon>
}

export function PhoneIcon(p: P) {
  return <Icon {...p}><rect x="6" y="2.5" width="12" height="19" rx="3" /><path d="M10.5 18h3" /></Icon>
}

export function GoogleLogo() {
  return (
    <span className="grid size-6 place-items-center rounded-full bg-white" aria-hidden="true">
      <svg viewBox="0 0 48 48" className="size-4">
        <path fill="#FFC107" d="M43.6 20.5H42V20H24v8h11.3C33.7 32.7 29.2 36 24 36c-6.6 0-12-5.4-12-12s5.4-12 12-12c3.1 0 5.8 1.2 7.9 3.1l5.7-5.7C34 6.1 29.3 4 24 4 12.9 4 4 12.9 4 24s8.9 20 20 20 20-8.9 20-20c0-1.2-.1-2.3-.4-3.5z" />
        <path fill="#FF3D00" d="M6.3 14.7l6.6 4.8C14.7 15.1 19 12 24 12c3.1 0 5.8 1.2 7.9 3.1l5.7-5.7C34 6.1 29.3 4 24 4 16.3 4 9.7 8.3 6.3 14.7z" />
        <path fill="#4CAF50" d="M24 44c5.2 0 9.9-2 13.4-5.2l-6.2-5.2C29.2 35.1 26.7 36 24 36c-5.2 0-9.6-3.3-11.3-7.9l-6.5 5C9.5 39.6 16.2 44 24 44z" />
        <path fill="#1976D2" d="M43.6 20.5H42V20H24v8h11.3c-.8 2.2-2.2 4.2-4.1 5.6l6.2 5.2C37 39.2 44 34 44 24c0-1.2-.1-2.3-.4-3.5z" />
      </svg>
    </span>
  )
}

export const SearchIcon = (p: P) => <Icon {...p}><circle cx="11" cy="11" r="7" /><path d="M20 20l-4-4" /></Icon>
export const ArrowLeftIcon = (p: P) => <Icon {...p}><path d="M19 12H5M11 6l-6 6 6 6" /></Icon>
export const PencilIcon = (p: P) => <Icon {...p}><path d="M4 20h4L19 9l-4-4L4 16z" /><path d="M13.5 6.5l4 4" /></Icon>
export const ArchiveIcon = (p: P) => <Icon {...p}><rect x="3" y="4" width="18" height="5" rx="1.5" /><path d="M5 9v9a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V9M10 13h4" /></Icon>
export const TrashIcon = (p: P) => <Icon {...p}><path d="M4 7h16M10 11v6M14 11v6M6 7l1 12a2 2 0 0 0 2 2h6a2 2 0 0 0 2-2l1-12M9 7V4h6v3" /></Icon>
export const UserPlusIcon = (p: P) => <Icon {...p}><circle cx="9" cy="8" r="3.5" /><path d="M3 20c.7-3.6 3-5.5 6-5.5s5.3 1.9 6 5.5M18 8v6M15 11h6" /></Icon>
export const LinkIcon = (p: P) => <Icon {...p}><path d="M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1" /><path d="M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1" /></Icon>
export const CopyIcon = (p: P) => <Icon {...p}><rect x="8" y="8" width="12" height="12" rx="2" /><path d="M16 8V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h2" /></Icon>
export const ShareIcon = (p: P) => <Icon {...p}><path d="M12 15V4M8 8l4-4 4 4" /><path d="M5 12v6a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-6" /></Icon>
export const ChatIcon = (p: P) => <Icon {...p}><path d="M4 18.5V6a2 2 0 0 1 2-2h12a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H8z" /><path d="M8 9h8M8 12.5h5" /></Icon>
export const ContactsIcon = (p: P) => <Icon {...p}><rect x="4" y="3" width="15" height="18" rx="2" /><circle cx="11.5" cy="10" r="2.6" /><path d="M7.5 17c.6-2 2.1-3 4-3s3.4 1 4 3M21 7v3M21 14v3" /></Icon>
export const SendIcon = (p: P) => <Icon {...p}><path d="M4 12l16-8-6 16-2.5-6.5z" /><path d="M11.5 13.5L20 4" /></Icon>
export const FlagIcon = (p: P) => <Icon {...p}><path d="M5 21V4M5 4h11l-2 4 2 4H5" /></Icon>
export const ArrowDownIcon = (p: P) => <Icon {...p}><path d="M12 5v14M6 13l6 6 6-6" /></Icon>
export const InboxIcon = (p: P) => <Icon {...p}><path d="M4 13l2.4-7.2A1.8 1.8 0 0 1 8.1 4.5h7.8a1.8 1.8 0 0 1 1.7 1.3L20 13v5a1.5 1.5 0 0 1-1.5 1.5h-13A1.5 1.5 0 0 1 4 18z" /><path d="M4 13h4.5l1.3 2.5h4.4l1.3-2.5H20" /></Icon>
export const UploadIcon = (p: P) => <Icon {...p}><path d="M12 15V4M7.5 8.5L12 4l4.5 4.5" /><path d="M5 14v4a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-4" /></Icon>
