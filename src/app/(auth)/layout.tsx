export default function AuthLayout({ children }: { children: React.ReactNode }) {
  return <main className="mx-auto max-w-sm space-y-6 px-4 py-16">{children}</main>;
}
