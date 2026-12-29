import Link from "next/link";
import { SignOut } from "./live";

export default function AppLayout({ children }: { children: React.ReactNode }) {
  return (
    <>
      <nav aria-label="Main" className="flex flex-wrap gap-x-6 gap-y-2 border-b border-neutral-300 px-6 py-3">
        <Link href="/inbox" className="font-semibold">Inbox</Link>
        <Link href="/fixes">Fixes</Link>
        <Link href="/results">Results</Link>
        <Link href="/knowledge">Knowledge</Link>
        <Link href="/settings/members">Members</Link>
        <Link href="/settings/companies">Companies</Link>
        <Link href="/settings/connections">Connections</Link>
        <Link href="/settings/autonomy">AI</Link>
        <Link href="/settings/data">Data</Link>
        <Link href="/settings/security">Security</Link>
        <span className="ml-auto"><SignOut /></span>
      </nav>
      {children}
    </>
  );
}
